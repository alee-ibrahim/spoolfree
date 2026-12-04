#Requires -Version 5.1
<#
.SYNOPSIS
    Runs at user logon (as the user).
    1. Legacy takeover for the user's own \\server\share connections (per-user connections are invisible
       to SYSTEM): matched against the rules the sync task published; removed in "on" mode, only
       reported in "dry-run" mode. Results go to %ProgramData%\Spoolfree\UserTakeover\<SID>.json and
       reach the server with the next sync report.
    1b. (0.9.0) "Remove unmanaged printers" for the user's own connections: every \\server\share connection is
       reported (<SID>.unmanaged.json) and, when the PC's setting is on, removed unless the keep list keeps it.
       Nothing is removed while no Spoolfree queue exists, and the user's default is first moved to a Spoolfree
       queue (the printer the connection is a copy of, the OU default or the first Spoolfree printer).
    2. If the user's default printer was a queue removed by takeover, the replacing Spoolfree queue
       becomes the default.
    2c. (0.9.9) A default left on the temporary "<name> (Spoolfree)" queue of a make-before-break switch, which no
       longer exists, becomes <name>.
    3. Applies the default printer chosen by Spoolfree policy, but only when that policy value changed
       since it was last applied for this user, so a user's own choice is otherwise kept.
.PARAMETER DefaultOnly
    (0.9.9) Run by the one-off "Spoolfree Default Restore" task that the sync starts in a logged-on user's session right
    after it re-created that user's default printer: only steps 2 (PendingDefault, carry-over) and 2c, then records the
    default. No takeover, no unmanaged removal and no policy default mid-session.
#>
param([switch]$DefaultOnly)
$ErrorActionPreference = 'SilentlyContinue'
Import-Module (Join-Path $PSScriptRoot 'Spoolfree.Agent.psm1') -Force

function Set-UserDefault([string]$Name) {
    # 0.9.8: no Win32_Printer here. Any Win32_Printer query (even with a Name filter) makes Windows open the
    # settings of EVERY queue, and an IPP Class Driver queue asks its printer for its capabilities: 23-40 s per
    # query measured on PCs with 6-7 driverless queues, at every logon, while the user starts Word and Outlook.
    if (-not $Name -or -not (Get-SpoolfreeQueueByName -Name $Name)) { return $false }
    # Stop Windows from replacing the default with the last-used printer.
    New-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows NT\CurrentVersion\Windows' -Name LegacyDefaultPrinterMode -Value 1 -PropertyType DWord -Force | Out-Null
    try {
        (New-Object -ComObject WScript.Network).SetDefaultPrinter($Name)
    } catch {
        return $false
    }
    return ((Get-SpoolfreeUserDefaultQueue) -eq $Name)
}

$userKey = 'HKCU:\Software\Spoolfree'
if (-not (Test-Path $userKey)) { New-Item -Path $userKey -Force | Out-Null }

# --- 1. Legacy takeover of per-user connections ---------------------------------------------------
$currentDefault = Get-SpoolfreeUserDefaultQueue   # read BEFORE removing anything
$takeover = Get-SpoolfreeTakeoverState
$removedHere = @{}
if ($takeover -and -not $DefaultOnly) {
    $results = New-Object System.Collections.Generic.List[object]
    $servers = @(Get-SpoolfreeProperty $takeover 'servers' | Where-Object { $_ } | ForEach-Object { [string]$_ })
    $rules = @(Get-SpoolfreeProperty $takeover 'rules' | Where-Object { $_ })
    if ($rules.Count -gt 0 -and $servers.Count -gt 0) {
        $queues = Get-SpoolfreeQueueInventory -ConnectionsOnly
        foreach ($r in $rules) {
            $printer = [pscustomobject]@{
                name   = [string](Get-SpoolfreeProperty $r 'printer')
                legacy = [pscustomobject]@{ mode = [string](Get-SpoolfreeProperty $r 'mode'); shares = @(Get-SpoolfreeProperty $r 'shares') }
            }
            $found = @(Get-SpoolfreeLegacyMatches -Printer $printer -Queues $queues -LegacyServers $servers -ConnectionsOnly)
            foreach ($m in $found) {
                $entry = [ordered]@{ printer = $printer.name; queue = $m.Queue; reason = $m.Reason; action = 'would-remove' }
                if ($printer.legacy.mode -eq 'on') {
                    try {
                        Remove-SpoolfreeQueue -Name $m.Queue
                        $entry.action = 'removed'
                        $removedHere[$m.Queue] = $printer.name
                    } catch {
                        $entry.action = 'failed'
                        $entry['error'] = $_.Exception.Message
                    }
                }
                $results.Add([pscustomobject]$entry)
            }
        }
    }
    # Always overwrite, so results of rules that no longer apply disappear.
    $dir = Join-Path $env:ProgramData 'Spoolfree\UserTakeover'
    if (Test-Path $dir) {
        $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
        $json = if ($results.Count) { ConvertTo-Json -InputObject @($results.ToArray()) -Depth 3 -Compress } else { '[]' }
        Set-Content -LiteralPath (Join-Path $dir "$sid.json") -Value $json -Encoding UTF8
    }
}

# --- 1b. Unmanaged printers: the user's own connections (0.9.0) ---------------------------------------------
$unmanaged = Get-SpoolfreeProperty $takeover 'unmanaged'
if ($unmanaged -and -not $DefaultOnly) {
    $u = Get-SpoolfreeUnmanagedSettings ([pscustomobject]@{ unmanaged = $unmanaged })
    $userResults = New-Object System.Collections.Generic.List[object]
    $existingNow = @(Get-Printer | ForEach-Object { [string]$_.Name })
    $spoolfree = @(@(Get-SpoolfreeProperty $unmanaged 'spoolfree') | Where-Object { $_ } | ForEach-Object { [string]$_ } | Where-Object { $existingNow -contains $_ })
    $servers = @(Get-SpoolfreeProperty $unmanaged 'servers' | Where-Object { $_ } | ForEach-Object { [string]$_ })
    $rules = @(Get-SpoolfreeProperty $takeover 'rules' | Where-Object { $_ })
    $printerSets = @(foreach ($r in $rules) {
            [pscustomobject]@{ Printer = [pscustomobject]@{ name = [string](Get-SpoolfreeProperty $r 'printer'); legacy = [pscustomobject]@{ mode = [string](Get-SpoolfreeProperty $r 'mode'); shares = @(Get-SpoolfreeProperty $r 'shares') } }; Addresses = @() }
        })
    $connections = @(Get-SpoolfreeQueueInventory -ConnectionsOnly)
    $found = @(Get-SpoolfreeUnmanagedQueues -Queues $connections -Printers $printerSets -LegacyServers $servers -Scope 'user')
    $decision = Get-SpoolfreeUnmanagedPlan -Entries $found -Mode $u.Mode -Keep $u.Keep -KeepLocal $u.KeepLocal -SpoolfreeCount $spoolfree.Count -TakeoverModes (Get-SpoolfreeTakeoverModes -Printers $printerSets)
    foreach ($e in @($decision.Entries)) {
        if ($e['action'] -eq 'remove') {
            $queue = [string]$e['queue']
            $replacement = Get-SpoolfreeUnmanagedReplacement -Entry $e -DefaultPrinter ([string](Get-SpoolfreeProperty $unmanaged 'defaultQueue')) -Spoolfree $spoolfree
            $isDefault = $currentDefault -and $currentDefault -ieq $queue
            if ($isDefault -and -not ($replacement -and (Set-UserDefault $replacement))) {
                $e['action'] = 'kept'
                $e['reason'] = 'the user''s default printer, and no Spoolfree printer could become the default'
            } else {
                try {
                    Remove-SpoolfreeQueue -Name $queue
                    $e['action'] = 'removed'
                    if ($replacement) { $removedHere[$queue] = $replacement }
                    if ($isDefault) { $currentDefault = $replacement }
                } catch {
                    $e['action'] = 'failed'
                    $e['error'] = $_.Exception.Message
                }
            }
        }
        $userResults.Add($e)
    }
    $dir = Join-Path $env:ProgramData 'Spoolfree\UserTakeover'
    if (Test-Path $dir) {
        $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
        $json = if ($userResults.Count) { ConvertTo-Json -InputObject @($userResults.ToArray() | Select-Object -First 200) -Depth 3 -Compress } else { '[]' }
        Set-Content -LiteralPath (Join-Path $dir "$sid.unmanaged.json") -Value $json -Encoding UTF8
    }
}

# --- 2. Default printer carry-over -------------------------------------------------------------------
# A carry-over that could not be applied yet (Spoolfree queue not created yet) is retried at the next logon.
$pending = (Get-ItemProperty -Path $userKey -Name PendingDefault).PendingDefault
if ($pending) {
    if (Set-UserDefault $pending) { Remove-ItemProperty -Path $userKey -Name PendingDefault }
}
if ($currentDefault) {
    $map = Merge-SpoolfreeRemovedMap -Previous (Get-SpoolfreeProperty $takeover 'removedMap') -New $removedHere
    $replacement = $null
    foreach ($k in $map.Keys) { if ($k -ieq $currentDefault) { $replacement = $map[$k]; break } }
    if ($replacement -and -not (Get-SpoolfreeQueueByName -Name $currentDefault)) {
        if (-not (Set-UserDefault $replacement)) {
            New-ItemProperty -Path $userKey -Name PendingDefault -Value $replacement -PropertyType String -Force | Out-Null
        }
    }
}

# --- 2b. Default printer across rename / replace --------------------------------------------------------
# The sync re-creates a queue on Replace or rename; Windows then drops it as the user's default. The default
# recorded at the previous logon is restored when its queue was re-created since then.
$lastKnown = Get-ItemProperty -Path $userKey -ErrorAction SilentlyContinue
$lastName = if ($lastKnown -and $lastKnown.PSObject.Properties['LastKnownDefault']) { [string]$lastKnown.LastKnownDefault } else { '' }
$lastAt = if ($lastKnown -and $lastKnown.PSObject.Properties['LastKnownDefaultAt']) { [string]$lastKnown.LastKnownDefaultAt } else { '' }
$existingNames = @(Get-Printer | ForEach-Object { [string]$_.Name })
# Mid-session (-DefaultOnly) the sync already said which default to restore (PendingDefault, step 2); the logon-time
# record could be older than a choice the user made since, so it is not used then.
if (-not $DefaultOnly) {
    $restore = Get-SpoolfreeDefaultRestore -CurrentDefault $currentDefault -LastKnownDefault $lastName -LastKnownAt $lastAt `
        -Recreated (Get-SpoolfreeProperty $takeover 'recreated') -Existing $existingNames
    if ($restore -and (Set-UserDefault $restore)) { $currentDefault = $restore }
}

# --- 2c. Default left on a temporary switch queue (0.9.9) -----------------------------------------------
# Before 0.9.9 a user who stayed logged on through a make-before-break switch could end up with the temporary
# "<name> (Spoolfree)" queue as default; that queue is renamed to <name>, so the default becomes <name>.
$final = Get-SpoolfreeFinalQueueName -Name (Get-SpoolfreeUserDefaultQueue) -Existing $existingNames
if ($final) { Set-UserDefault $final | Out-Null }

# --- 3. Policy default --------------------------------------------------------------------------------
$wanted = (Get-ItemProperty -Path 'HKLM:\SOFTWARE\Spoolfree\Public' -Name DefaultPrinter).DefaultPrinter
$applied = (Get-ItemProperty -Path $userKey -Name AppliedDefault).AppliedDefault
if ($wanted -and $applied -ne $wanted -and -not $DefaultOnly) {
    if (Set-UserDefault $wanted) {
        New-ItemProperty -Path $userKey -Name AppliedDefault -Value $wanted -PropertyType String -Force | Out-Null
    }
}

# --- 4. Remember this user's default for the next logon (rename/replace restore) ------------------------
$now = Get-SpoolfreeUserDefaultQueue
if ($now) {
    New-ItemProperty -Path $userKey -Name LastKnownDefault -Value $now -PropertyType String -Force | Out-Null
    New-ItemProperty -Path $userKey -Name LastKnownDefaultAt -Value ([datetime]::UtcNow.ToString('o')) -PropertyType String -Force | Out-Null
}
