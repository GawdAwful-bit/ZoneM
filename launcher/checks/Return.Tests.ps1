#requires -Version 7.0
# Explicit opt-in. Only joins an existing loopback server at the first character offer.
param(
    [Parameter(Mandatory)][string]$Game,
    [Parameter(Mandatory)][ValidateRange(1,65535)][int]$Port,
    # Opt in only with a disposable server. This creates a real character there.
    [switch]$SubmitDisposableCharacter,
    [string]$Manifest
)
$ErrorActionPreference='Stop'
$repo=(Resolve-Path "$PSScriptRoot/../..").Path
$Game=(Resolve-Path -LiteralPath $Game).Path
$parent=(Get-Item -LiteralPath "$repo/.local").FullName
if((Get-Item -LiteralPath $parent -Force).LinkType){throw 'Linked work folder'}
$test=(New-Item -ItemType Directory -Path "$parent/return-$([guid]::NewGuid().ToString('N').Substring(0,9))").FullName
$client=$null
try {
    Add-Type -AssemblyName PresentationFramework
    [void][Reflection.Assembly]::LoadFrom("$PSScriptRoot/bin/Release/net8.0-windows/ZoneM.dll")
    [void][ZoneM.RayLink]::Client($Game)
    foreach($dir in 'bin','gamedata'){
        Copy-Item -LiteralPath "$Game/$dir" -Destination "$test/$dir" -Recurse
    }
    foreach($file in 'fsgame.ltx','default-44100.mhr','default-48000.mhr','raylink_parts.txt'){
        Copy-Item -LiteralPath "$Game/$file" -Destination $test
    }
    [void](New-Item -ItemType Directory -Path "$test/db")
    Copy-Item -LiteralPath "$Game/db/files.db0","$Game/db/shaders.db0" -Destination "$test/db"
    foreach($dir in 'configs','levels','meshes','sounds','textures'){
        [void](New-Item -ItemType Junction -Path "$test/db/$dir" -Target "$Game/db/$dir")
    }
    $address=[ZoneM.Server]::Parse('Return check',"127.0.0.1:$Port")
    $cmd=[ZoneM.RayLink]::Command($test,'ZoneMReturn',$address)
    [ZoneM.RayLink]::UseModules($cmd,"$repo/modules",'community')
    $cmd.ArgumentList.Add('-silent_error_mode')
    $run=$cmd.WorkingDirectory
    if(!$Manifest){$Manifest="$repo/modules/hosted/community/manifest.json"}
    $index=Get-Content -LiteralPath $Manifest -Raw|ConvertFrom-Json
    if(!$cmd.ArgumentList[1].StartsWith("zm_"+$index.layout.Substring(0,20))){throw 'Community fingerprint changed'}
    $data="$run/gamedata"
    # This test-only UI action is absent from the launcher and all published packs.
    @'
[content]
name = ZoneM return check
[local]
scripts\modxml_zm_leave_probe.script
'@|Set-Content -LiteralPath "$data/configs/coop_content_zm_leave_probe.ltx" -Encoding ascii
    $probe=@'
local done, installed = false, false
local submit = false
local function hook()
    if installed then return end
    installed = true
    printf("[ZoneM test] menu hook")
    local class = coop_menu_char.UICoopNewChar
    local update = class.Update
    class.Update = function(self)
        update(self)
        if done or not self:IsShown() or not self.offer or not self.offer.join then return end
        self.check_frames = (self.check_frames or 0) + 1
        if self.check_frames < 12 then return end
        if submit then
            if self.check_frames == 12 then
                assert(self.zm_character and self.CC.loadout:IsShown())
                self:OnFactionClicked()
                assert(self.zm_picking)
                printf("[ZoneM test] opened faction picker")
            elseif self.check_frames == 28 then
                self:OnFactionSelect("freedom")
                assert(self.faction == "freedom" and self.access)
                local balance = self.points_left
                for idx, cell in pairs(self.CC.loadout.cell) do
                    local price = cell.flags.value or 0
                    if cell:IsShown() and price > 0 and price <= balance then
                        local name = cell.section
                        self:On_CC_Mouse1("loadout", idx)
                        assert(self.points_left == balance-price and self:Bought()[1] == name)
                        printf("[ZoneM test] selected freedom and " .. name .. " for " .. tostring(price))
                        break
                    end
                end
                assert(#self:Bought()==1)
                self:OnStart()
                assert(self.zm_character.step=="review")
                self.zm_confirm = device():time_continual()+600
            elseif self.zm_confirm and device():time_continual() >= self.zm_confirm then
                done=true
                self:OnStart()
                assert(self.zm_character.submitted)
                printf("[ZoneM test] submitted character")
            end
            return
        end
        done = true
        printf("[ZoneM test] selecting Leave")
        self:OnLater()
    end
end
function on_xml_read()
    printf("[ZoneM test] registering")
    RegisterScriptCallback("main_menu_on_init", hook)
    RegisterScriptCallback("on_xml_read", function(path)
        if path:find("ui_coop_menu_char",1,true) then hook() end
    end)
end
'@
    if($SubmitDisposableCharacter){$probe=$probe.Replace("local submit = false","local submit = true")}
    $probe|Set-Content -LiteralPath "$data/scripts/modxml_zm_leave_probe.script" -Encoding ascii
    'g_always_active on','rs_screenmode windowed','vid_mode 1280x720','snd_volume_eff 0','snd_volume_music 0' |
        Set-Content -LiteralPath "$test/appdata/user.ltx" -Encoding ascii
    $client=[ZoneM.RayLink]::Launch($cmd)
    "Disposable client $($client.Id) in $test"
    $deadline=[DateTime]::UtcNow.AddSeconds(100)
    while(!$client.WaitForExit(500)){
        $log=(Get-ChildItem -Path "$test/appdata/logs/*.log" -ErrorAction Ignore|Get-Content -Raw -ErrorAction Ignore) -join ' '
        if($log -match 'FATAL ERROR|mod list differs|LUA error|choice refused|choice was refused'){throw 'Join failed'}
        if($SubmitDisposableCharacter -and $log.Contains('[ZoneM test] submitted character') -and
            $log.Contains('character chosen: freedom') -and $log.Contains('world received (')){
            'PASS selected faction, bought gear, confirmed and received the world'
            return
        }
        if($log.Contains('[ZoneM test] selecting Leave') -and !$client.WaitForExit(10000)){throw 'Leave did not close the game'}
        if([DateTime]::UtcNow -ge $deadline){throw 'Character window did not open'}
    }
    if($SubmitDisposableCharacter){throw 'Client exited before receiving the world'}
    $log=Get-Content -Path "$test/appdata/logs/*.log" -Raw
    foreach($line in 'choice window open','[ZoneM test] selecting Leave','left the session from the choice window','[ZoneM] returning to launcher'){
        if(!$log.Contains($line)){throw "Missing $line"}
    }
    if($client.ExitCode -ne 0 -or $log -match 'FATAL ERROR'){throw 'Unclean client exit'}
    'PASS native character Leave disconnected and closed the disposable client normally'
} finally {
    if($client -and !$client.HasExited){
        if(!$client.CloseMainWindow() -or !$client.WaitForExit(5000)){$client.Kill();$client.WaitForExit()}
    }
    Get-ChildItem -Path "$test/appdata/logs/*.log" -ErrorAction Ignore|Get-Content |
        Select-String '\[ZoneM|coop-char|left the session|mod list differs|FATAL ERROR|LUA error|character chosen|world received|^\[error\]|^!.*(fail|error|zm_)|^Expression|^Arguments' |
        Select-Object -Last 20 |ForEach-Object Line
    $item=Get-Item -LiteralPath $test -Force
    if($item.Parent.FullName -ne $parent -or $item.Name -notmatch '^return-[a-f0-9]{9}$' -or $item.LinkType){throw 'Unexpected test directory'}
    foreach($link in Get-ChildItem -LiteralPath $test -Recurse -Force -Attributes ReparsePoint){
        if($link.LinkType -ne 'Junction' -or !$link.FullName.StartsWith($test+'\')){throw 'Unexpected link'}
        [IO.Directory]::Delete($link.FullName,$false)
    }
    Remove-Item -LiteralPath $test -Recurse
}
