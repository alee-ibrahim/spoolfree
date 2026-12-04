#Requires -Modules @{ ModuleName = 'Pester'; ModuleVersion = '5.0' }
# 0.9.9: a logged-on user whose default printer the sync re-created (Replace, driverless <-> vendor switch, rename) gets
# it back straight away, under its final name, instead of keeping "<name> (Spoolfree)" until the next logon.
# Run: Invoke-Pester -Path agent/tests

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..\Spoolfree.Agent.psm1') -Force
    $script:Sid1 = 'S-1-5-21-1111111111-2222222222-3333333333-1101'
    $script:Sid2 = 'S-1-5-21-1111111111-2222222222-3333333333-1102'
    $script:Sid3 = 'S-1-12-1-1111111111-2222222222-3333333333-4444444444'
}

Describe 'Get-SpoolfreeSwitchQueueName / ConvertFrom-SpoolfreeDeviceValue' {
    It 'names the temporary switch queue' {
        Get-SpoolfreeSwitchQueueName '9F Admin Copier' | Should -Be '9F Admin Copier (Spoolfree)'
    }
    It 'reads the queue name from a Device value, commas in the name included' {
        ConvertFrom-SpoolfreeDeviceValue 'Office HP,winspool,Ne01:' | Should -Be 'Office HP'
        ConvertFrom-SpoolfreeDeviceValue 'Floor 2, east,winspool,Ne03:' | Should -Be 'Floor 2, east'
        ConvertFrom-SpoolfreeDeviceValue '' | Should -BeNullOrEmpty
        ConvertFrom-SpoolfreeDeviceValue $null | Should -BeNullOrEmpty
    }
}

Describe 'Get-SpoolfreeFinalQueueName' {
    It 'maps a temporary switch queue that is gone to the final queue, as Windows spells it' {
        Get-SpoolfreeFinalQueueName -Name '9F Admin Copier (Spoolfree)' -Existing @('9f admin copier', 'Other') | Should -Be '9f admin copier'
    }
    It 'leaves a temporary queue that still exists (a switch in progress) alone' {
        Get-SpoolfreeFinalQueueName -Name 'Copier (Spoolfree)' -Existing @('Copier', 'Copier (Spoolfree)') | Should -BeNullOrEmpty
    }
    It 'returns nothing when the final queue does not exist, or for other names' {
        Get-SpoolfreeFinalQueueName -Name 'Copier (Spoolfree)' -Existing @('Other') | Should -BeNullOrEmpty
        Get-SpoolfreeFinalQueueName -Name 'Copier' -Existing @('Copier') | Should -BeNullOrEmpty
        Get-SpoolfreeFinalQueueName -Name ' (Spoolfree)' -Existing @('') | Should -BeNullOrEmpty
        Get-SpoolfreeFinalQueueName -Name '' -Existing @('Copier') | Should -BeNullOrEmpty
    }
}

Describe 'Get-SpoolfreeLoadedUserDefaults' {
    It 'reads the default of each loaded user profile, skipping service accounts, _Classes hives and users without one' {
        $devices = @{
            $script:Sid1 = 'Copier,winspool,Ne01:'
            $script:Sid2 = ''
            $script:Sid3 = 'Lab Colour,winspool,Ne02:'
            'S-1-5-18'   = 'System Printer,winspool,Ne00:'
            "$($script:Sid1)_Classes" = 'Wrong,winspool,Ne00:'
        }
        $r = @(Get-SpoolfreeLoadedUserDefaults -GetSids { @($devices.Keys) } -ReadDevice { param($sid) $devices[$sid] })
        $r.Count | Should -Be 2
        ($r | Where-Object Sid -EQ $script:Sid1).Default | Should -Be 'Copier'
        ($r | Where-Object Sid -EQ $script:Sid3).Default | Should -Be 'Lab Colour'
    }
    It 'skips a profile whose value cannot be read' {
        $r = @(Get-SpoolfreeLoadedUserDefaults -GetSids { @($script:Sid1) } -ReadDevice { throw 'access denied' })
        $r.Count | Should -Be 0
    }
}

Describe 'Get-SpoolfreeSessionDefaultRestores' {
    It 'restores the default of users whose default queue was re-created in this sync' {
        $before = @(
            [pscustomobject]@{ Sid = $script:Sid1; Default = '9F Admin Copier' },
            [pscustomobject]@{ Sid = $script:Sid2; Default = 'Lab Colour' }
        )
        $r = @(Get-SpoolfreeSessionDefaultRestores -Before $before -Moved @{ '9F Admin Copier' = '9F Admin Copier' } -Added @('9F Admin Copier'))
        $r.Count | Should -Be 1
        $r[0].Sid | Should -Be $script:Sid1
        $r[0].Queue | Should -Be '9F Admin Copier'
        $r[0].From | Should -Be '9F Admin Copier'
        $r[0].Reason | Should -Be 'recreated'
    }
    It 'follows a rename and a legacy queue replaced while its Spoolfree queue was created (case-insensitive)' {
        $before = @(
            [pscustomobject]@{ Sid = $script:Sid1; Default = 'old name' },
            [pscustomobject]@{ Sid = $script:Sid2; Default = 'BRN3C2AF45C07E5' }
        )
        $moved = @{ 'Old Name' = '7F New Name'; 'BRN3C2AF45C07E5' = '7F IT Brother' }
        $r = @(Get-SpoolfreeSessionDefaultRestores -Before $before -Moved $moved -Added @('7F New Name', '7F IT Brother'))
        ($r | Where-Object Sid -EQ $script:Sid1).Queue | Should -Be '7F New Name'
        ($r | Where-Object Sid -EQ $script:Sid2).Queue | Should -Be '7F IT Brother'
    }
    It 'does nothing when the switch failed and the old queue was kept (not created in this sync)' {
        $before = @([pscustomobject]@{ Sid = $script:Sid1; Default = 'Copier' })
        @(Get-SpoolfreeSessionDefaultRestores -Before $before -Moved @{ 'Copier' = 'Copier' } -Added @()).Count | Should -Be 0
    }
    It 'moves a default left on a temporary switch queue (agent before 0.9.9) to the final queue' {
        $before = @([pscustomobject]@{ Sid = $script:Sid1; Default = '9F Admin Copier (Spoolfree)' })
        $r = @(Get-SpoolfreeSessionDefaultRestores -Before $before -Existing @('9F Admin Copier'))
        $r.Count | Should -Be 1
        $r[0].Queue | Should -Be '9F Admin Copier'
        $r[0].Reason | Should -Be 'switch-name'
    }
    It 'returns nothing without defaults' {
        @(Get-SpoolfreeSessionDefaultRestores -Before @() -Moved @{ 'A' = 'A' } -Added @('A')).Count | Should -Be 0
    }
}

Describe 'Get-SpoolfreeSessionUsers' {
    It 'one entry per user with a desktop session; no service accounts' {
        $owners = @(
            [pscustomobject]@{ Sid = $script:Sid1; User = 'CORP\amy' },
            [pscustomobject]@{ Sid = $script:Sid1; User = 'CORP\amy' },
            [pscustomobject]@{ Sid = $script:Sid2; User = 'CORP\bob' },
            [pscustomobject]@{ Sid = 'S-1-5-18'; User = 'NT AUTHORITY\SYSTEM' },
            [pscustomobject]@{ Sid = $script:Sid3; User = '' }
        )
        $r = @(Get-SpoolfreeSessionUsers -GetShellOwners { $owners })
        $r.Count | Should -Be 2
        $r[0].User | Should -Be 'CORP\amy'
        $r[1].Sid | Should -Be $script:Sid2
    }
}

Describe 'Start-SpoolfreeUserDefaultRestore' {
    BeforeEach {
        $script:pending = @{}
        $script:tasks = New-Object System.Collections.Generic.List[object]
        $script:setPending = { param($sid, $queue) $script:pending[$sid] = $queue }
        $script:getPending = { param($sid) $script:pending[$sid] }
        $script:register = { param($name, $user, $file) $script:tasks.Add([pscustomobject]@{ Name = $name; User = $user; Script = $file }) }
        $script:sessions = { @([pscustomobject]@{ Sid = $script:Sid1; User = 'CORP\amy' }) }
        $script:file = 'C:\Program Files\Spoolfree\current\Set-SpoolfreeUserDefault.ps1'
    }
    It 'stores the queue for the next logon and starts a one-off task in the user''s session' {
        $restores = @([pscustomobject]@{ Sid = $script:Sid1; From = 'Copier'; Queue = 'Copier'; Reason = 'recreated' })
        $lines = @(Start-SpoolfreeUserDefaultRestore -Restores $restores -Script $script:file -GetSessions $script:sessions -GetPending $script:getPending -SetPending $script:setPending -RegisterTask $script:register)
        $script:pending[$script:Sid1] | Should -Be 'Copier'
        $script:tasks.Count | Should -Be 1
        $script:tasks[0].User | Should -Be 'CORP\amy'
        $script:tasks[0].Script | Should -Be $script:file
        $script:tasks[0].Name | Should -BeLike 'Spoolfree Default Restore *'
        $lines[0] | Should -BeLike "*CORP\amy*'Copier'*started*"
    }
    It 'only stores the queue when the user has no desktop session (restored at the next logon)' {
        $restores = @([pscustomobject]@{ Sid = $script:Sid2; From = 'Copier'; Queue = 'Copier'; Reason = 'recreated' })
        $lines = @(Start-SpoolfreeUserDefaultRestore -Restores $restores -Script $script:file -GetSessions $script:sessions -GetPending $script:getPending -SetPending $script:setPending -RegisterTask $script:register)
        $script:pending[$script:Sid2] | Should -Be 'Copier'
        $script:tasks.Count | Should -Be 0
        $lines[0] | Should -BeLike '*next logon*'
    }
    It 'falls back to the next logon when the task cannot be started' {
        $restores = @([pscustomobject]@{ Sid = $script:Sid1; From = 'Copier'; Queue = 'Copier'; Reason = 'recreated' })
        $lines = @(Start-SpoolfreeUserDefaultRestore -Restores $restores -Script $script:file -GetSessions $script:sessions -GetPending $script:getPending -SetPending $script:setPending -RegisterTask { throw 'access denied' })
        $script:pending[$script:Sid1] | Should -Be 'Copier'
        $lines[0] | Should -BeLike '*could not start*access denied*next logon*'
    }
    It 'does not ask again for a switch-name fix already stored, but always for a fresh re-creation' {
        $script:pending[$script:Sid1] = 'Copier'
        $fix = @([pscustomobject]@{ Sid = $script:Sid1; From = 'Copier (Spoolfree)'; Queue = 'Copier'; Reason = 'switch-name' })
        @(Start-SpoolfreeUserDefaultRestore -Restores $fix -Script $script:file -GetSessions $script:sessions -GetPending $script:getPending -SetPending $script:setPending -RegisterTask $script:register).Count | Should -Be 0
        $script:tasks.Count | Should -Be 0
        $fresh = @([pscustomobject]@{ Sid = $script:Sid1; From = 'Copier'; Queue = 'Copier'; Reason = 'recreated' })
        Start-SpoolfreeUserDefaultRestore -Restores $fresh -Script $script:file -GetSessions $script:sessions -GetPending $script:getPending -SetPending $script:setPending -RegisterTask $script:register | Out-Null
        $script:tasks.Count | Should -Be 1
    }
    It 'skips the task when the queue cannot be stored' {
        $restores = @([pscustomobject]@{ Sid = $script:Sid1; From = 'Copier'; Queue = 'Copier'; Reason = 'recreated' })
        $lines = @(Start-SpoolfreeUserDefaultRestore -Restores $restores -Script $script:file -GetSessions $script:sessions -GetPending $script:getPending -SetPending { throw 'hive not loaded' } -RegisterTask $script:register)
        $script:tasks.Count | Should -Be 0
        $lines[0] | Should -BeLike '*could not store*'
    }
}

Describe 'Leftover default restore tasks' {
    It 'are removed with the test page tasks once older than 15 minutes, never the logon task' {
        $now = Get-Date '2026-12-04T10:00:00'
        $tasks = @(
            [pscustomobject]@{ TaskName = 'Spoolfree Default Restore old'; Date = '2026-12-04T09:30:00' },
            [pscustomobject]@{ TaskName = 'Spoolfree Default Restore running'; Date = '2026-12-04T09:58:00' },
            [pscustomobject]@{ TaskName = 'Spoolfree User Default'; Date = '2026-01-01T00:00:00' }
        )
        $script:gone = @()
        Remove-SpoolfreeTestPageTasks -GetTasks { $tasks } -Unregister { param($n) $script:gone += $n } -Now $now
        $script:gone | Should -Be @('Spoolfree Default Restore old')
    }
}

Describe 'Set-SpoolfreeUserDefault.ps1 -DefaultOnly' {
    BeforeAll { $script:text = Get-Content (Join-Path $PSScriptRoot '..\Set-SpoolfreeUserDefault.ps1') -Raw }
    It 'has the switch and skips takeover, unmanaged removal, the logon-time restore and the policy default' {
        $script:text | Should -Match 'param\(\[switch\]\$DefaultOnly\)'
        $script:text | Should -Match 'if \(\$takeover -and -not \$DefaultOnly\)'
        $script:text | Should -Match 'if \(\$unmanaged -and -not \$DefaultOnly\)'
        $script:text | Should -Match 'if \(-not \$DefaultOnly\) \{\s+\$restore = Get-SpoolfreeDefaultRestore'
        $script:text | Should -Match '\$applied -ne \$wanted -and -not \$DefaultOnly'
    }
    It 'still uses WScript.Network and never Win32_Printer' {
        $script:text | Should -Match 'WScript\.Network'
        ($script:text -split "`n" | Where-Object { $_ -notmatch '^\s*#' -and $_ -match 'Win32_Printer' }).Count | Should -Be 0
    }
}
