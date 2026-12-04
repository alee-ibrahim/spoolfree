#Requires -Modules @{ ModuleName = 'Pester'; ModuleVersion = '5.0' }
# 0.9.9 PC fixes: driver package architectures (ARM64 PCs), zips with "\" directory entries (HP UPD), stuck jobs that
# keep an old queue pending deletion, leftover "<name> (Spoolfree)" queues, and a stopped Print Spooler.
# Run: Invoke-Pester -Path agent/tests

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..\Spoolfree.Agent.psm1') -Force
    $script:Sha = ('ab' * 32)
    function script:VendorPrinter([object[]]$Architectures = $null, [string]$Mode = 'vendor') {
        $d = [pscustomobject]@{
            mode = 'vendor'; packageId = '11111111-1111-4111-8111-111111111111'; packageName = 'Brother HL-L5100DN'
            sha256 = $script:Sha; size = 100; url = '/api/agent/drivers/11111111-1111-4111-8111-111111111111'
            driverName = 'Brother HL-L5100DN series'; inf = 'BRPRM15A.INF'; catalog = 'BRPRM15A.CAT'; protocol = 'raw9100'; lprQueue = $null
        }
        if ($null -ne $Architectures) { $d | Add-Member -NotePropertyName architectures -NotePropertyValue $Architectures }
        $p = [pscustomobject]@{ id = 'p1'; name = 'Office Laser'; revision = 1; host = '192.0.2.20'; ippUrl = 'http://192.0.2.20:631/ipp/print'; location = ''; driverMode = $Mode }
        if ($Mode -eq 'vendor') { $p | Add-Member -NotePropertyName driver -NotePropertyValue $d }
        else { $p | Add-Member -NotePropertyName fallbackDriver -NotePropertyValue $d }
        $p
    }
    Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
    function script:NewZip([string]$Path, [System.Collections.IDictionary]$Entries) {
        $fs = [IO.File]::Create($Path)
        $zip = New-Object IO.Compression.ZipArchive($fs, [IO.Compression.ZipArchiveMode]::Create)
        foreach ($n in $Entries.Keys) {
            $e = $zip.CreateEntry($n)
            if ($null -ne $Entries[$n]) { $w = New-Object IO.StreamWriter($e.Open()); $w.Write([string]$Entries[$n]); $w.Dispose() }
        }
        $zip.Dispose(); $fs.Dispose()
    }
}

Describe 'Zip entries with "\" separators (HP UPD: "The directory name is invalid")' {
    It 'knows directory entries by either separator' {
        Test-SpoolfreeZipDirectoryEntry 'Drivers/Dot4/' | Should -BeTrue
        Test-SpoolfreeZipDirectoryEntry 'Drivers\Dot4\' | Should -BeTrue
        Test-SpoolfreeZipDirectoryEntry 'Drivers\Dot4\a.dll' | Should -BeFalse
        Test-SpoolfreeZipDirectoryEntry '' | Should -BeFalse
    }
    It 'extracts a package whose directory entries use backslashes' {
        # The HP Universal Print Driver zip: "Drivers\Dot4\", "Drivers\Dot4\AMD64\", then files below them.
        NewZip "$TestDrive\upd.zip" ([ordered]@{ 'Drivers\Dot4\' = $null; 'Drivers\Dot4\AMD64\' = $null; 'Drivers\Dot4\AMD64\winxp\difxapi.dll' = 'x'; 'hpcu360u.inf' = 'inf'; 'hpcu360u.cat' = 'cat' })
        Expand-SpoolfreeZip -Path "$TestDrive\upd.zip" -Destination "$TestDrive\upd"
        Test-Path -LiteralPath "$TestDrive\upd\Drivers\Dot4\AMD64" -PathType Container | Should -BeTrue
        Test-Path -LiteralPath "$TestDrive\upd\Drivers\Dot4\AMD64\winxp\difxapi.dll" -PathType Leaf | Should -BeTrue
        Test-Path -LiteralPath "$TestDrive\upd\hpcu360u.inf" -PathType Leaf | Should -BeTrue
    }
    It 'still refuses backslash escapes' {
        NewZip "$TestDrive\evil.zip" ([ordered]@{ 'ok.inf' = 'x'; '..\evil.txt' = 'x' })
        { Expand-SpoolfreeZip -Path "$TestDrive\evil.zip" -Destination "$TestDrive\evil" } | Should -Throw '*Unsafe path*'
    }
}

Describe 'Driver architectures' {
    It 'reads the architectures from [Manufacturer] decorations' {
        Get-SpoolfreeInfArchitectures "[Version]`r`nClass=Printer`r`n[Manufacturer]`r`n%HP%=HP,NTAMD64`r`n[HP.NTAMD64]`r`n" | Should -Be @('x64')
        Get-SpoolfreeInfArchitectures "[Manufacturer]`n%MFG%=Models,ntx86.6.0.3,ntamd64.6.0.3,ntarm64,ntamd64.6.1 ; comment`n" | Should -Be @('arm64', 'x64', 'x86')
        Get-SpoolfreeInfArchitectures "[Manufacturer]`n%MFG%=Models`n" | Should -Be @('x86')
        @(Get-SpoolfreeInfArchitectures "[Version]`nClass=Printer").Count | Should -Be 0
    }
    It 'maps PROCESSOR_ARCHITECTURE values' {
        ConvertTo-SpoolfreeArchitecture 'AMD64' | Should -Be 'x64'
        ConvertTo-SpoolfreeArchitecture 'ARM64' | Should -Be 'arm64'
        ConvertTo-SpoolfreeArchitecture 'x86' | Should -Be 'x86'
        ConvertTo-SpoolfreeArchitecture 'IA64' | Should -BeNullOrEmpty
    }
    It 'reads manifest architectures with the vendor driver' {
        (Get-SpoolfreeVendorDriver (VendorPrinter @('x64', 'ARM64'))).Architectures | Should -Be @('x64', 'arm64')
        @((Get-SpoolfreeVendorDriver (VendorPrinter)).Architectures).Count | Should -Be 0
    }
    It 'decides support: x64 always, else manifest, else what this PC read, else unknown' {
        $v = Get-SpoolfreeVendorDriver (VendorPrinter @('x64'))
        Get-SpoolfreeArchitectureSupport -Vendor $v -Architecture 'x64' | Should -Be 'supported'
        Get-SpoolfreeArchitectureSupport -Vendor $v -Architecture 'arm64' | Should -Be 'unsupported'
        Get-SpoolfreeArchitectureSupport -Vendor (Get-SpoolfreeVendorDriver (VendorPrinter @('x64', 'arm64'))) -Architecture 'arm64' | Should -Be 'supported'
        $old = Get-SpoolfreeVendorDriver (VendorPrinter)
        Get-SpoolfreeArchitectureSupport -Vendor $old -Architecture 'arm64' | Should -Be 'unknown'
        Get-SpoolfreeArchitectureSupport -Vendor $old -Architecture 'arm64' -Known @('x64') | Should -Be 'unsupported'
        Get-SpoolfreeArchitectureSupport -Vendor $old -Architecture 'arm64' -Known @('x64', 'arm64') | Should -Be 'supported'
    }
    It 'makes an ARM64 PC keep the driverless queue of an amd64-only vendor printer, with one clear message' {
        $p = VendorPrinter @('x64')
        $r = Resolve-SpoolfreeArchitecturePrinter -Printer $p -Architecture 'arm64'
        $r.Printer.driverMode | Should -Be 'driverless'
        Get-SpoolfreeVendorDriver $r.Printer | Should -BeNullOrEmpty
        @($r.Skipped).Count | Should -Be 1
        $r.Skipped[0].Message | Should -BeLike "no ARM64 driver in package 'Brother HL-L5100DN' (it has x64 only)*driverless*"
        # The manifest printer is unchanged, and the plan keeps the existing driverless queue (no switch, no download).
        $p.driverMode | Should -Be 'vendor'
        $marker = [pscustomobject]@{ Name = 'Office Laser'; Id = 'p1'; Revision = 1; Url = 'http://192.0.2.20:631/ipp/print' }
        (Get-SpoolfreePlan -Desired @($r.Printer) -Installed @($marker) -Existing @('Office Laser'))[0].Action | Should -Be 'Keep'
    }
    It 'uses what this PC recorded for packages the manifest has no architectures for' {
        $r = Resolve-SpoolfreeArchitecturePrinter -Printer (VendorPrinter) -Architecture 'arm64' -KnownArchitectures { param($s) if ($s -eq ('ab' * 32)) { @('x64') } }
        $r.Printer.driverMode | Should -Be 'driverless'
        $r2 = Resolve-SpoolfreeArchitecturePrinter -Printer (VendorPrinter) -Architecture 'arm64'
        $r2.Printer.driverMode | Should -Be 'vendor'
        @($r2.Skipped).Count | Should -Be 0
    }
    It 'drops an unsupported vendor fallback of a driverless printer' {
        $r = Resolve-SpoolfreeArchitecturePrinter -Printer (VendorPrinter @('x64') -Mode 'driverless') -Architecture 'arm64'
        Get-SpoolfreeFallbackDriver $r.Printer | Should -BeNullOrEmpty
        $r.Skipped[0].Kind | Should -Be 'fallbackDriver'
    }
    It 'leaves x64 and supported packages alone' {
        (Resolve-SpoolfreeArchitecturePrinter -Printer (VendorPrinter @('x64')) -Architecture 'x64').Printer.driverMode | Should -Be 'vendor'
        (Resolve-SpoolfreeArchitecturePrinter -Printer (VendorPrinter @('x64', 'arm64')) -Architecture 'arm64').Printer.driverMode | Should -Be 'vendor'
    }
}

Describe 'Install-SpoolfreeVendorDriver on an ARM64 PC' {
    BeforeAll {
        $script:Zip = "$TestDrive\pkg.zip"
        NewZip $script:Zip ([ordered]@{ 'BRPRM15A.INF' = "[Version]`r`nClass=Printer`r`nCatalogFile=BRPRM15A.CAT`r`n[Manufacturer]`r`n%Brother%=Brother,NTamd64`r`n"; 'BRPRM15A.CAT' = 'catalog' })
        $script:ZipSha = (Get-FileHash -Algorithm SHA256 $script:Zip).Hash.ToLowerInvariant()
        $script:ZipLen = (Get-Item $script:Zip).Length
    }
    BeforeEach {
        $script:V = [pscustomobject]@{
            PackageId = '1'; PackageName = 'Brother HL-L5100DN'; Sha256 = $script:ZipSha; Size = $script:ZipLen; Url = '/api/agent/drivers/x'
            DriverName = 'Brother HL-L5100DN series'; Inf = 'BRPRM15A.INF'; Catalog = 'BRPRM15A.CAT'; Protocol = 'raw9100'; LprQueue = 'lp'; Architectures = @()
        }
        Mock -ModuleName Spoolfree.Agent New-SpoolfreeSystemDirectory { New-Item -ItemType Directory -Path "$TestDrive\stage$((Get-Random))" -Force | Select-Object -ExpandProperty FullName }
        Mock -ModuleName Spoolfree.Agent Save-SpoolfreeDownload { Copy-Item $script:Zip $Path }
        Mock -ModuleName Spoolfree.Agent Get-SpoolfreeDriverState { $null }
        Mock -ModuleName Spoolfree.Agent Set-SpoolfreeDriverState { }
        Mock -ModuleName Spoolfree.Agent Set-SpoolfreeDriverArchitectures { }
        Mock -ModuleName Spoolfree.Agent Get-AuthenticodeSignature { [pscustomobject]@{ Status = 'Valid'; StatusMessage = 'ok'; SignerCertificate = $null } }
        Mock -ModuleName Spoolfree.Agent Invoke-SpoolfreePnpUtil { [pscustomobject]@{ Code = 0; Output = 'ok' } }
        Mock -ModuleName Spoolfree.Agent Add-PrinterDriver { }
        Mock -ModuleName Spoolfree.Agent Get-PrinterDriver { $null }
    }
    It 'reads an unknown package once, records its architectures and stops before pnputil' {
        $err = $null
        try { Install-SpoolfreeVendorDriver -Vendor $script:V -BaseUrl 'https://s' -Token 't' -Architecture 'arm64' } catch { $err = $_.Exception.Message }
        Test-SpoolfreeArchitectureError $err | Should -BeLike "no ARM64 driver in package 'Brother HL-L5100DN' (it has x64 only)*"
        Should -Invoke -ModuleName Spoolfree.Agent Save-SpoolfreeDownload -Times 1
        Should -Invoke -ModuleName Spoolfree.Agent Set-SpoolfreeDriverArchitectures -Times 1 -ParameterFilter { (@($Architectures) -join ',') -eq 'x64' }
        Should -Invoke -ModuleName Spoolfree.Agent Invoke-SpoolfreePnpUtil -Times 0
        Should -Invoke -ModuleName Spoolfree.Agent Add-PrinterDriver -Times 0
    }
    It 'does not download a package it knows is amd64-only' {
        Mock -ModuleName Spoolfree.Agent Get-SpoolfreeDriverState { [pscustomobject]@{ DriverNames = @(); InstalledAt = ''; Signer = ''; Architectures = @('x64') } }
        { Install-SpoolfreeVendorDriver -Vendor $script:V -BaseUrl 'https://s' -Token 't' -Architecture 'arm64' } | Should -Throw 'Unsupported architecture: *'
        $script:V.Architectures = @('x64')
        Mock -ModuleName Spoolfree.Agent Get-SpoolfreeDriverState { $null }
        { Install-SpoolfreeVendorDriver -Vendor $script:V -BaseUrl 'https://s' -Token 't' -Architecture 'arm64' } | Should -Throw 'Unsupported architecture: *'
        Should -Invoke -ModuleName Spoolfree.Agent Save-SpoolfreeDownload -Times 0
    }
    It 'installs it on x64 as before' {
        Install-SpoolfreeVendorDriver -Vendor $script:V -BaseUrl 'https://s' -Token 't' -Architecture 'x64' | Should -Be 'installed'
        Should -Invoke -ModuleName Spoolfree.Agent Invoke-SpoolfreePnpUtil -Times 1
    }
    It 'tells architecture errors from other errors' {
        Test-SpoolfreeArchitectureError 'pnputil /add-driver failed (exit 5)' | Should -BeNullOrEmpty
        Test-SpoolfreeArchitectureError '' | Should -BeNullOrEmpty
    }
}

Describe 'Stuck jobs (old queue pending deletion)' {
    It 'reads the pending-deletion flag from PrinterStatus' {
        Test-SpoolfreeQueuePendingDeletion ([pscustomobject]@{ Name = 'A'; PrinterStatus = 'PendingDeletion, NoToner' }) | Should -BeTrue
        Test-SpoolfreeQueuePendingDeletion ([pscustomobject]@{ Name = 'A'; PrinterStatus = 'Normal' }) | Should -BeFalse
        Test-SpoolfreeQueuePendingDeletion $null | Should -BeFalse
    }
    It 'names the job count, the oldest job and its status, never the document' {
        $now = [datetime]::new(2026, 12, 4, 10, 0, 0, [DateTimeKind]::Utc)
        $jobs = @(
            [pscustomobject]@{ Id = 9; Status = 'Error, Deleting, Complete, Retained'; Submitted = [datetime]::new(2026, 12, 2, 11, 54, 0, [DateTimeKind]::Utc); Document = 'secret.pdf' },
            [pscustomobject]@{ Id = 10; Status = 'Spooling'; Submitted = [datetime]::new(2026, 12, 4, 9, 0, 0, [DateTimeKind]::Utc); Document = 'other.docx' }
        )
        $m = Get-SpoolfreeStuckQueueMessage -Name 'Floor 2 Brother MFC-L5915DW' -Jobs $jobs -Now $now
        $m | Should -BeLike "Queue 'Floor 2 Brother MFC-L5915DW' cannot be removed: 2 stuck job(s), oldest since 2026-12-02 11:54Z (46 h), status 'Error, Deleting, Complete, Retained'.*"
        $m | Should -Not -BeLike '*secret*'
        Get-SpoolfreeStuckQueueMessage -Name 'Q' -Jobs @() | Should -BeLike "*pending deletion*restart the Print Spooler*"
    }
    It 'Remove-SpoolfreeQueue reports the jobs that keep a queue' {
        InModuleScope Spoolfree.Agent {
            Mock Get-Printer { @([pscustomobject]@{ Name = 'Old'; PrinterStatus = 'PendingDeletion' }) }
            Mock -RemoveParameterType InputObject Remove-Printer { }
            Mock Get-SpoolfreeQueueJobs { @([pscustomobject]@{ Id = 9; Status = 'Error, Deleting'; Submitted = [datetime]::UtcNow.AddHours(-30); Document = 'x' }) }
            { Remove-SpoolfreeQueue -Name 'Old' } | Should -Throw "Queue 'Old' cannot be removed: 1 stuck job(s)*Spoolfree does not delete print jobs*"
        }
    }
}

Describe 'Leftover "<name> (Spoolfree)" queues' {
    BeforeAll {
        function script:Q([string]$Name, [string]$Status = 'Normal', [string]$Comment = 'Managed by Spoolfree [p1]') { [pscustomobject]@{ Name = $Name; PrinterStatus = $Status; Comment = $Comment } }
    }
    It 'removes the temporary queue when the final queue exists' {
        Get-SpoolfreeLeftoverSwitchQueues -Queues @((Q 'Bureau'), (Q 'Bureau (Spoolfree)')) -Names @('Bureau') | Should -Be @('Bureau (Spoolfree)')
    }
    It 'keeps it while it is the working queue (final missing or pending deletion), and never touches foreign queues' {
        @(Get-SpoolfreeLeftoverSwitchQueues -Queues @((Q 'Bureau (Spoolfree)')) -Names @('Bureau')).Count | Should -Be 0
        @(Get-SpoolfreeLeftoverSwitchQueues -Queues @((Q 'Bureau' 'PendingDeletion'), (Q 'Bureau (Spoolfree)')) -Names @('Bureau')).Count | Should -Be 0
        @(Get-SpoolfreeLeftoverSwitchQueues -Queues @((Q 'Bureau'), (Q 'Bureau (Spoolfree)' -Comment 'added by hand')) -Names @('Bureau')).Count | Should -Be 0
        @(Get-SpoolfreeLeftoverSwitchQueues -Queues @((Q 'Bureau'), (Q 'Bureau (Spoolfree)')) -Names @('Other')).Count | Should -Be 0
    }
}

Describe 'Print Spooler check' {
    It 'words each state once' {
        Get-SpoolfreeSpoolerMessage -Status 'Stopped' -StartType 'Automatic' -StartError 'out of memory' | Should -Be 'Print Spooler is stopped; starting it failed: out of memory; printers were not synced (nobody can print on this PC until it runs).'
        Get-SpoolfreeSpoolerMessage -Status 'Stopped' -StartType 'Disabled' | Should -BeLike 'Print Spooler is disabled (start type Disabled, not started by Spoolfree)*'
        Get-SpoolfreeSpoolerMessage -Status 'Running' -QueryError 'The spooler service is not reachable.' | Should -BeLike 'Print Spooler is running but not reachable*'
        Get-SpoolfreeSpoolerMessage -Status '' | Should -BeLike '*not found*'
    }
    It 'starts a stopped Automatic spooler once' {
        InModuleScope Spoolfree.Agent {
            $script:svc = [pscustomobject]@{ Status = 'Stopped'; StartType = 'Automatic' }
            $script:svc | Add-Member -MemberType ScriptMethod -Name WaitForStatus -Value { param($s, $t) $this.Status = 'Running' }
            $script:svc | Add-Member -MemberType ScriptMethod -Name Refresh -Value { }
            Mock Get-Service { $script:svc }
            Mock Start-Service { }
            Mock Get-Printer { @() }
            $r = Get-SpoolfreeSpoolerState
            $r.Ok | Should -BeTrue
            $r.Started | Should -BeTrue
            Should -Invoke Start-Service -Times 1
        }
    }
    It 'leaves a Manual or Disabled spooler alone and reports it' {
        InModuleScope Spoolfree.Agent {
            $script:svc = [pscustomobject]@{ Status = 'Stopped'; StartType = 'Disabled' }
            $script:svc | Add-Member -MemberType ScriptMethod -Name Refresh -Value { }
            Mock Get-Service { $script:svc }
            Mock Start-Service { }
            $r = Get-SpoolfreeSpoolerState
            $r.Ok | Should -BeFalse
            $r.Message | Should -BeLike 'Print Spooler is disabled*'
            Should -Invoke Start-Service -Times 0
        }
    }
    It 'reports a running spooler that does not answer' {
        InModuleScope Spoolfree.Agent {
            Mock Get-Service { [pscustomobject]@{ Status = 'Running'; StartType = 'Automatic' } }
            Mock Get-Printer { throw 'The spooler service is not reachable.' }
            $r = Get-SpoolfreeSpoolerState
            $r.Ok | Should -BeFalse
            $r.Message | Should -BeLike '*not reachable*'
        }
    }
    It 'does not start it with -NoStart (WhatIf)' {
        InModuleScope Spoolfree.Agent {
            $script:svc = [pscustomobject]@{ Status = 'Stopped'; StartType = 'Automatic' }
            $script:svc | Add-Member -MemberType ScriptMethod -Name Refresh -Value { }
            Mock Get-Service { $script:svc }
            Mock Start-Service { }
            (Get-SpoolfreeSpoolerState -NoStart).Ok | Should -BeFalse
            Should -Invoke Start-Service -Times 0
        }
    }
}
