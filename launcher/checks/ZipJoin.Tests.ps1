#requires -Version 7.0
# Uses a fresh local folder. Only -LivePort joins an already authorized loopback server.
param(
 [Parameter(Mandatory)][string]$Archive,
 [string]$OfflinePatch,
 [switch]$BackgroundClient,
 [ValidateRange(1,65535)][int]$LivePort,
 [string]$Revision
)
$ErrorActionPreference='Stop'
$repo=(Resolve-Path "$PSScriptRoot/../..").Path
$Archive=(Resolve-Path -LiteralPath $Archive).Path
if (!$Revision) { $Revision=git -C $repo log -1 --format=%H -- modules/hosted/community/manifest.json }
if ($Revision -cnotmatch '^[0-9a-f]{40}$'){throw 'Expected a pinned Git revision'}
$uri="https://raw.githubusercontent.com/GawdAwful-bit/ZoneM/$Revision/modules/hosted/community/manifest.json"
$manifest="$repo/modules/hosted/community/manifest.json"
$hash=(Get-FileHash $manifest).Hash
$index=Get-Content $manifest -Raw|ConvertFrom-Json
$homeDir=Join-Path $repo (".local/drop-"+[guid]::NewGuid().ToString('N').Substring(0,10))
[void](New-Item -ItemType Directory -Path $homeDir)
"Disposable launcher folder $homeDir"
if($OfflinePatch){Copy-Item -LiteralPath $OfflinePatch -Destination "$homeDir/anomaly-coop-0.102.0.zip"}
$game="$homeDir\Game"
Add-Type -AssemblyName PresentationFramework
[void][Reflection.Assembly]::LoadFrom("$PSScriptRoot/bin/Release/net8.0-windows/ZoneM.dll")
$oldContext=[Threading.SynchronizationContext]::Current
$window=$null
function Wait-Launcher([scriptblock]$Condition,[int]$Seconds) {
 $frame=[Windows.Threading.DispatcherFrame]::new()
 $end=[DateTime]::UtcNow.AddSeconds($Seconds)
 $timer=[Windows.Threading.DispatcherTimer]::new()
 $timer.Interval=[timespan]::FromMilliseconds(200)
 $timer.Add_Tick({if((& $Condition) -or [DateTime]::UtcNow -gt $end){$frame.Continue=$false}})
 $timer.Start()
 try {[Windows.Threading.Dispatcher]::PushFrame($frame)} finally {$timer.Stop()}
 if(!(& $Condition)){throw "Timeout. $($status.Text)"}
}
try {
 $endpoint=if($LivePort){"127.0.0.1:$LivePort"}else{"localhost:27960"}
 [Collections.Generic.List[ZoneM.Server]]$rows=@([ZoneM.Server]::Parse("Community",$endpoint,$uri))
 [ZoneM.Settings]::new($game,"ZoneMCheck","",$rows,$null).Save($homeDir)
 [Func[ZoneM.PackReview,bool]]$trust={param($r) $r.Source.AbsoluteUri -ceq $uri -and $r.Digest -eq $hash -and $r.Files -eq $index.files.Count}
 $window=[ZoneM.MainWindow]::new($homeDir,$null,$trust)
 [Threading.SynchronizationContext]::SetSynchronizationContext([Windows.Threading.DispatcherSynchronizationContext]::new())
 $status=$window.FindName('Status')
 $join=$window.FindName('Join')
 if($window.FindName('Setup').Visibility -ne 'Visible' -or $join.IsEnabled){throw 'Setup screen missing'}
 $data=[Windows.DataObject]::new()
 $data.SetData([Windows.DataFormats]::FileDrop,[string[]]@($Archive))
 $drop=[Windows.DragEventArgs].GetConstructors(36)[0].Invoke(@($data,[Windows.DragDropKeyStates]::None,[Windows.DragDropEffects]::Copy,$window.FindName('DropZone'),[Windows.Point]::new(1,1)))
 $drop.RoutedEvent=[Windows.DragDrop]::PreviewDropEvent
 $window.RaiseEvent($drop)
 if(!$drop.Handled){throw 'Drop ignored'}
 Wait-Launcher {$window.IsEnabled} 600
 if(!$join.IsEnabled -or $window.FindName('Browser').Visibility -ne 'Visible'){throw $status.Text}
 if((Get-FileHash "$game/bin/AnomalyCoopDX11AVX.exe").Hash -ne 'ed9f67f798e6c942b1156c169f7c1ce9bba4975ae74f7ac934d687d95569d42e'){throw 'Wrong client'}
 if(Test-Path "$game/appdata"){throw 'Imported private game data'}
 'PASS WPF ZIP drop, verified Anomaly and RayLink b102, switched to server list'
 if(!$LivePort){return}
 if($BackgroundClient){
    # A hidden automation host cannot guarantee foreground focus. Keep the disposable client ticking.
    [void][IO.Directory]::CreateDirectory("$game/appdata")
    [IO.File]::WriteAllLines("$game/appdata/user.ltx",[string[]]@('g_always_active on','rs_screenmode windowed','vid_mode 1280x720'),[Text.Encoding]::ASCII)
 }
 $window.FindName('Servers').SelectedIndex=0
 $join.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Button]::ClickEvent))
 Wait-Launcher {$status.Text -like 'Started RayLink*' -or ($join.IsEnabled -and $join.Visibility -eq 'Visible')} 180
 if($status.Text -notlike 'Started RayLink*'){throw $status.Text}
 $run=Get-ChildItem -LiteralPath $game -Directory -Filter ("run_zm_"+$index.layout.Substring(0,20)+"_*")|Select-Object -ExpandProperty FullName -First 1
 if(!$run){throw 'Missing isolated game'}
 foreach($file in $index.files){
    if((Get-FileHash -LiteralPath "$run/gamedata/$($file.path)").Hash -ne $file.hash -or (Test-Path -LiteralPath "$game/gamedata/$($file.path)")){throw "Unexpected mod mount $($file.path)"}
 }
 "PASS $($index.files.Count) published files in the selected runtime only"
 function Read-ClientLog {
    (Get-ChildItem -Path "$game/appdata/logs/*.log" -ErrorAction SilentlyContinue|Get-Content -Raw -ErrorAction SilentlyContinue) -join " "
 }
 Wait-Launcher {$join.IsEnabled -or (Read-ClientLog) -match 'choice window open|Connected to the co-op session|FATAL ERROR'} 120
 $log=Read-ClientLog
 if(!$log.Contains("[ZoneM] direct join screen") -or !$log.Contains("client: connected to $endpoint") -or $log -notmatch 'choice window open|Connected to the co-op session' -or $log -match 'FATAL ERROR'){throw "Connection failed. $($status.Text)"}
 'PASS real client joined the selected loopback server'
} finally {
 if ($LivePort) {
    foreach($p in Get-Process -Name 'AnomalyCoopDX11AVX' -ErrorAction SilentlyContinue){
       if ($p.Path -and $p.Path.StartsWith("$game\",[StringComparison]::OrdinalIgnoreCase)) {
          if(!$p.CloseMainWindow() -or !$p.WaitForExit(4000)){$p.Kill();$p.WaitForExit()}
       }
    }
 }
 if($window){$window.Close()}
 [Threading.SynchronizationContext]::SetSynchronizationContext($oldContext)
}
