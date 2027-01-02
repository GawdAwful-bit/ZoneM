#requires -Version 7.0
# Windows only. Use a local build ZIP and the original unmodified b102 game.
# The only process started by Join is the test capture app. Outbound HTTPS to GitHub only.
param(
    [Parameter(Mandatory)][string]$Game,
    [Parameter(Mandatory)][string]$Zip,
    [string]$RejoinOptions,
    [ValidatePattern('^[a-f0-9]{40}$')][string]$Revision
)
$ErrorActionPreference='Stop'
$root=(Resolve-Path "$PSScriptRoot/../..").Path
$Game=(Resolve-Path -LiteralPath $Game).Path
$Zip=(Resolve-Path -LiteralPath $Zip).Path
$window=$null
$oldContext=[Threading.SynchronizationContext]::Current
$work=Join-Path $root '.local'
[void][IO.Directory]::CreateDirectory($work)
if ((Get-Item -LiteralPath $work -Force).LinkType) {throw 'Linked test parent'}
$test=Join-Path $work ("community-package-" + [guid]::NewGuid())
[void](New-Item -ItemType Directory -Path $test)
Push-Location -LiteralPath $root
try {
    if (!$Revision) {
        $Revision = git log -1 --format=%H -- modules/hosted/community/manifest.json
        if ($Revision -cnotmatch '^[a-f0-9]{40}$') { throw "No published manifest revision" }
    }
    Expand-Archive -LiteralPath $Zip -DestinationPath $test
    $folder=Join-Path $test 'ZoneM'
    foreach($file in Get-ChildItem -LiteralPath $folder -Recurse -File){
     $relative=[IO.Path]::GetRelativePath($folder,$file.FullName)
     if($relative -like 'Modules*') {
        $current=Join-Path $root $relative
        if((Get-FileHash -LiteralPath $file.FullName).Hash -ne (Get-FileHash -LiteralPath $current).Hash){throw "Mismatched $relative"}
     }
     if($file.Extension -eq '.xml'){[xml]$xml=Get-Content -LiteralPath $file.FullName -Raw}
    }
    if((Test-Path -LiteralPath "$folder/ZoneM.json") -or (Test-Path -LiteralPath "$folder/Game")){throw 'unexpected files'}
    "PASS portable ZIP verified, all UI XML well formed"
    Add-Type -AssemblyName PresentationFramework
    $bin=(Resolve-Path launcher/checks/bin/Release/net8.0-windows).Path
    [void][Reflection.Assembly]::LoadFrom("$bin/ZoneM.dll")
    $g="$folder/Game"
    [void][IO.Directory]::CreateDirectory("$g/bin")
    [void][IO.Directory]::CreateDirectory("$g/db/configs")
    [IO.File]::WriteAllText("$g/db/configs/scripts.db0","capture")
    Copy-Item -LiteralPath (Join-Path $Game 'gamedata') -Destination "$g/gamedata" -Recurse
    Copy-Item -LiteralPath (Join-Path $Game 'fsgame.ltx') -Destination "$g/fsgame.ltx"
    foreach($f in 'Checks.dll','Checks.deps.json','Checks.runtimeconfig.json','ZoneM.dll'){Copy-Item -LiteralPath "$bin/$f" -Destination "$g/bin/$f"}
    $fake=Join-Path "$g/bin" ([ZoneM.RayLink]::Image)
    Copy-Item -LiteralPath "$bin/Checks.exe" -Destination $fake
    if ((Get-FileHash -LiteralPath $fake).Hash -ne (Get-FileHash "$bin/Checks.exe").Hash){throw 'not stubbing'}
    $hostUrl="https://raw.githubusercontent.com/GawdAwful-bit/ZoneM/$Revision/modules/hosted/community/manifest.json"
    $expected=Get-Content modules/hosted/community/manifest.json -Raw|ConvertFrom-Json
    $expectedHash=(Get-FileHash modules/hosted/community/manifest.json).Hash
    [Collections.Generic.List[ZoneM.Server]]$rows=@([ZoneM.Server]::Parse("Community","localhost",$hostUrl))
    [ZoneM.Settings]::new($g,"Tester","",$rows,$null).Save($folder)
    [Func[ZoneM.PackReview,bool]]$trust={param($r) $r.Source.AbsoluteUri -eq $hostUrl -and $r.Files -eq $expected.files.Count -and $r.Digest -eq $expectedHash}
    $window=[ZoneM.MainWindow]::new($folder,$null,$trust)
    [Threading.SynchronizationContext]::SetSynchronizationContext([Windows.Threading.DispatcherSynchronizationContext]::new())
    $window.WindowStartupLocation='Manual'
    $window.Left=-16000
    $window.ShowActivated=$false
    $window.ShowInTaskbar=$false
    $window.Show()
    $returnState=@{hidden=$false}
    $window.Add_IsVisibleChanged({param($sender,$event) if(!$event.NewValue){$returnState.hidden=$true}})
    $button=$window.FindName('Join')
    $status=$window.FindName('Status')
    function Wait-ZoneWindow([scriptblock]$condition) {
     $frame=[Windows.Threading.DispatcherFrame]::new()
     $end=[DateTime]::UtcNow.AddSeconds(30)
     $timer=[Windows.Threading.DispatcherTimer]::new()
     $timer.Interval=[timespan]::FromMilliseconds(40)
     $timer.Add_Tick({if((& $condition) -or [DateTime]::UtcNow -gt $end){$frame.Continue=$false}})
     $timer.Start()
     [Windows.Threading.Dispatcher]::PushFrame($frame)
     $timer.Stop()
     if(!(& $condition)){throw $status.Text}
    }
    $window.FindName("Servers").SelectedIndex=0
    if ((Test-Path "$folder/ServerMods") -or !$button.IsEnabled){throw "unexpected selection side effect"}
    $button.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Button]::ClickEvent))
    Wait-ZoneWindow {$status.Text -eq 'Game closed.'}
    if(!$returnState.hidden -or !$window.IsVisible -or !$button.IsEnabled -or $window.FindName('Servers').SelectedIndex -ne 0){
        throw 'Launcher did not hide during play and restore the selected server on exit.'
    }
    'PASS launcher restored after game exit with server selected and Join enabled'
    $run=(Get-ChildItem -LiteralPath $g -Directory -Filter 'run_zm_*'|Select-Object -ExpandProperty FullName -First 1)
    if(!$run -or !(Test-Path "$run/db/configs/scripts.db0")){throw 'DB mount missing'}
    $result=Get-Content "$run/capture.json" -Raw|ConvertFrom-Json
    if($result[0] -ne '-fsltx' -or !$result[1].StartsWith('zm_'+$expected.layout.Substring(0,20)) -or $result[5] -ne 'localhost:27960' -or $result[6] -ne '-zonem_launcher'){throw 'capture failed'}
    if((Get-Content -LiteralPath "$run/$($result[1])" -Raw) -notmatch '(?m)^\$game_data\$.*\|\s*gamedata\\'){throw 'wrong archive mount'}
    foreach($f in $expected.files){
       if((Get-FileHash -LiteralPath "$run/gamedata/$($f.path)").Hash -ne $f.hash -or (Test-Path "$g/gamedata/$($f.path)")){throw "unexpected asset $($f.path)"}
    }
    $window.Close()
    $window=$null
    "PASS combined HTTPS result through WPF Join to capture client"
    $result
    # The game writes this file through the native gamedata mount on first run.
    $options=Join-Path $run 'gamedata/configs/axr_options.ltx'
    if($RejoinOptions){Copy-Item -LiteralPath $RejoinOptions -Destination $options}
    else {[IO.File]::WriteAllText($options,"[options]"+[Environment]::NewLine)}
    $optionsHash=(Get-FileHash -LiteralPath $options).Hash
    Rename-Item -LiteralPath "$run/capture.json" -NewName 'first-join.json'
    $window=[ZoneM.MainWindow]::new($folder,$null,[Func[ZoneM.PackReview,bool]]{param($r) $false})
    $button=$window.FindName('Join')
    $status=$window.FindName('Status')
    $button.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Button]::ClickEvent))
    Wait-ZoneWindow {$button.IsEnabled -and $button.Visibility -eq 'Visible'}
    if($status.Text -ne 'Game closed.' -or !(Test-Path -LiteralPath "$run/capture.json")){throw $status.Text}
    if((Get-FileHash -LiteralPath $options).Hash -ne $optionsHash -or
        (Get-FileHash "$run/capture.json").Hash -ne (Get-FileHash "$run/first-join.json").Hash){throw 'Changed settings or rejoin command'}
    $window.Close()
    $window=$null
    "PASS WPF rejoin after character chooser, same settings, command and approval"
    $layout=[ZoneM.Modules]::Server("$folder/Modules","community","$g/fsgame.ltx")
    if($layout.Fingerprint -ne $expected.layout -or $layout.File -eq $result[1]){throw 'server layout'}
    "PASS matching offline server preparation from ZIP, isolated server appdata"
} finally {
    if($window){$window.Close()}
    [Threading.SynchronizationContext]::SetSynchronizationContext($oldContext)
    Pop-Location
    $temp=Get-Item -LiteralPath $test -Force
    if($temp.Parent.FullName -eq $work -and $temp.FullName -eq $test -and !$temp.LinkType -and
        $temp.Name -match '^community-package-[0-9a-f-]{36}$'){
        Remove-Item -LiteralPath $temp.FullName -Force -Recurse
    }
}
