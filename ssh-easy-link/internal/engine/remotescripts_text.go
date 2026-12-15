package engine

// Code generated from the reference remote-scripts.mjs (e6947a8); the PowerShell text must stay byte-identical to
// C# v2.1 Engine.RemoteScript / RestoreScript. @LINE@, @TYPE@ and @BLOB@ are filled per key.

const addKeyTemplate = `$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue';[Console]::OutputEncoding=[Text.Encoding]::UTF8
try{
$k='@LINE@';$t='@TYPE@';$b='@BLOB@'
$id=[Security.Principal.WindowsIdentity]::GetCurrent();$adm=([Security.Principal.WindowsPrincipal]$id).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
$f=Join-Path $env:USERPROFILE '.ssh\authorized_keys';$tp=$false
if($adm){$p=(Get-CimInstance Win32_Service -Filter "Name='sshd'").PathName;if($p.StartsWith('"')){$exe=$p.Split('"')[1]}else{$exe=$p.Split(' ')[0]}
$c=Join-Path $env:ProgramData 'ssh\sshd_config';if($p -match '(?:^|\s)-f\s+(?:"([^"]+)"|(\S+))'){$c=if($Matches[1]){$Matches[1]}else{$Matches[2]}}
$ct=[IO.File]::ReadAllText($c);$tp=$ct -match '(?m)^# ssh-link temp-(?:password|disabled):'
$a=(& $exe -T -f $c -C ('user='+$env:USERNAME+',host='+$env:COMPUTERNAME+',addr=127.0.0.1')|?{$_ -like 'authorizedkeysfile *'}) -replace '^authorizedkeysfile ',''
if($a -match 'administrators_authorized_keys' -or $ct -match '(?im)^[ \t]*AuthorizedKeysFile[ \t]+[^\r\n]*administrators_authorized_keys'){$f=Join-Path $env:ProgramData 'ssh\administrators_authorized_keys'}elseif($a -notmatch '^\.ssh[\\/]authorized_keys(\s|$)'){throw "非标准 AuthorizedKeysFile=$a"}}
$d=Split-Path $f;if(!(Test-Path $d)){New-Item -ItemType Directory $d|Out-Null}
$o='';if(Test-Path $f){$o=[IO.File]::ReadAllText($f)}
$has=@($o -split "` + "`" + `n"|?{$_.TrimStart() -notlike '#*' -and $_ -match ('(^|\s)'+[regex]::Escape($t)+'\s+'+[regex]::Escape($b)+'(\s|$)')}).Count -gt 0
if(!$has){if(Test-Path $f){Copy-Item $f ($f+'.ssh-link-bak-'+(Get-Date -f yyyyMMddHHmmss))};$n=$o.TrimEnd("` + "`" + `r","` + "`" + `n");if($n){$n+="` + "`" + `r` + "`" + `n"};[IO.File]::WriteAllText($f,$n+$k+"` + "`" + `r` + "`" + `n",(New-Object Text.UTF8Encoding $false))}
$g=@('/grant','*S-1-5-32-544:F','/grant','*S-1-5-18:F');if($f -notmatch 'administrators_authorized_keys'){$g+=@('/grant',('*'+$id.User.Value+':F'))}
icacls $f /inheritance:r @g|Out-Null;if($LASTEXITCODE){throw 'icacls 设置授权文件权限失败'}
'SSH-LINK-RESULT:'+(@{User=$id.Name;Computer=[Net.Dns]::GetHostName();File=$f;Admin=$adm;Added=!$has;TempPassword=$tp}|ConvertTo-Json -Compress)
}catch{'SSH-LINK-ERROR:'+$_.Exception.Message;exit 1}`

const revokeKeyTemplate = `$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue';[Console]::OutputEncoding=[Text.Encoding]::UTF8
try{
$k='@LINE@';$t='@TYPE@';$b='@BLOB@'
$id=[Security.Principal.WindowsIdentity]::GetCurrent();$adm=([Security.Principal.WindowsPrincipal]$id).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
$f=Join-Path $env:USERPROFILE '.ssh\authorized_keys';$tp=$false
if($adm){$p=(Get-CimInstance Win32_Service -Filter "Name='sshd'").PathName;if($p.StartsWith('"')){$exe=$p.Split('"')[1]}else{$exe=$p.Split(' ')[0]}
$c=Join-Path $env:ProgramData 'ssh\sshd_config';if($p -match '(?:^|\s)-f\s+(?:"([^"]+)"|(\S+))'){$c=if($Matches[1]){$Matches[1]}else{$Matches[2]}}
$ct=[IO.File]::ReadAllText($c);$tp=$ct -match '(?m)^# ssh-link temp-(?:password|disabled):'
$a=(& $exe -T -f $c -C ('user='+$env:USERNAME+',host='+$env:COMPUTERNAME+',addr=127.0.0.1')|?{$_ -like 'authorizedkeysfile *'}) -replace '^authorizedkeysfile ',''
if($a -match 'administrators_authorized_keys' -or $ct -match '(?im)^[ \t]*AuthorizedKeysFile[ \t]+[^\r\n]*administrators_authorized_keys'){$f=Join-Path $env:ProgramData 'ssh\administrators_authorized_keys'}elseif($a -notmatch '^\.ssh[\\/]authorized_keys(\s|$)'){throw "非标准 AuthorizedKeysFile=$a"}}
$o='';if(Test-Path $f){$o=[IO.File]::ReadAllText($f)}
$all=@($o -split "` + "`" + `n");$keep=@($all|?{!($_.TrimStart() -notlike '#*' -and $_ -match ('(^|\s)'+[regex]::Escape($t)+'\s+'+[regex]::Escape($b)+'(\s|$)'))});$removed=$all.Count-$keep.Count
if($removed){Copy-Item $f ($f+'.ssh-link-bak-'+(Get-Date -f yyyyMMddHHmmss));[IO.File]::WriteAllText($f,($keep -join "` + "`" + `n"),(New-Object Text.UTF8Encoding $false))}
'SSH-LINK-RESULT:'+(@{User=$id.Name;Computer=[Net.Dns]::GetHostName();File=$f;Admin=$adm;Removed=$removed}|ConvertTo-Json -Compress)
}catch{'SSH-LINK-ERROR:'+$_.Exception.Message;exit 1}`

const safeRevokeKeyTemplate = `$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue';[Console]::OutputEncoding=[Text.Encoding]::UTF8
try{
$t='@TYPE@';$b='@BLOB@'
$id=[Security.Principal.WindowsIdentity]::GetCurrent();$adm=([Security.Principal.WindowsPrincipal]$id).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
$f=Join-Path $env:USERPROFILE '.ssh\authorized_keys';$c=Join-Path $env:ProgramData 'ssh\sshd_config'
$p='';try{$s=Get-CimInstance Win32_Service -Filter "Name='sshd'" -EA 0;if($s){$p=[string]$s.PathName}}catch{}
if($p -match '(?:^|\s)-f\s+(?:"([^"]+)"|(\S+))'){$c=if($Matches[1]){$Matches[1]}else{$Matches[2]}}
$hc=$false;$ct='';try{if(Test-Path $c){$ct=[IO.File]::ReadAllText($c);$hc=$true}}catch{}
if($adm){$a='';if($p){$exe=if($p.StartsWith('"')){$p.Split('"')[1]}else{$p.Split(' ')[0]};if(Test-Path $exe){$a=(& $exe -T -f $c -C "user=$env:USERNAME,host=$env:COMPUTERNAME,addr=127.0.0.1"|?{$_ -like 'authorizedkeysfile *'}) -replace '^authorizedkeysfile ',''}}
if($a -match 'administrators_authorized_keys' -or $ct -match '(?im)^[ \t]*AuthorizedKeysFile[ \t]+[^\r\n]*administrators_authorized_keys'){$f=Join-Path $env:ProgramData 'ssh\administrators_authorized_keys'}elseif($a -and $a -notmatch '^\.ssh[\\/]authorized_keys(\s|$)'){throw "非标准 AuthorizedKeysFile=$a"}}
$o='';if(Test-Path $f){$o=[IO.File]::ReadAllText($f)}
$all=@($o -split "` + "`" + `n");$keep=@($all|?{$s=$_.TrimStart();if($s -like '#*'){return $true};$w=@(-split $s);for($i=0;$i -lt $w.Count-1;$i++){if($w[$i] -ceq $t -and $w[$i+1] -ceq $b){return $false}};$true});$rm=$all.Count-$keep.Count
$rx='^(?!#)(?:[^\s"]+\s+)?(?:sk-ssh-ed25519@openssh\.com|sk-ecdsa-sha2-nistp256@openssh\.com|ecdsa-sha2-nistp(?:256|384|521)|ssh-(?:ed25519|rsa|dss))\s+[A-Za-z0-9+/]+={0,2}(?:\s|$)'
$rem=@($keep|?{[regex]::Replace($_.Trim(),'"(?:\\.|[^"\\])*"','Q') -cmatch $rx}).Count
$res=@{User=$id.Name;Computer=[Net.Dns]::GetHostName();File=$f;Admin=$adm;Removed=$rm}
if($rm -gt 0 -and $rem -eq 0 -and $hc){$pa='';$am=$null
foreach($ln in ($ct -split "` + "`" + `n")){$x=($ln -replace '#.*$','').Trim();if(!$x){continue};$u=@(-split $x);if($u[0] -ieq 'Match'){break};if($u.Count -lt 2){continue};if(!$pa -and $u[0] -ieq 'PasswordAuthentication'){$pa=$u[1].ToLower()}elseif($null -eq $am -and $u[0] -ieq 'AuthenticationMethods'){$am=@($u[1..($u.Count-1)])}}
$ok=(!$pa -or $pa -eq 'yes');if($ok -and $null -ne $am){$ok=$false;foreach($alt in $am){$al=$alt.ToLower();if($al -eq 'any'){$ok=$true;break};$ps=@($al -split ',');$pOk=$ps.Count -gt 0;foreach($m in $ps){if($m -ne 'password' -and $m -notlike 'keyboard-interactive*'){$pOk=$false;break}};if($pOk){$ok=$true;break}}}
if(!$ok){$res.Removed=0;$res.Blocked='NO_AUTHORIZED_KEYS'}}
if($res.Removed){Copy-Item $f ($f+'.ssh-link-bak-'+(Get-Date -f yyyyMMddHHmmss));[IO.File]::WriteAllText($f,($keep -join "` + "`" + `n"),[Text.UTF8Encoding]::new($false))}
'SSH-LINK-RESULT:'+($res|ConvertTo-Json -Compress)
}catch{'SSH-LINK-ERROR:'+$_.Exception.Message;exit 1}`

const restorePasswordScript = `$ErrorActionPreference='Stop';$p=(Get-CimInstance Win32_Service -Filter "Name='sshd'").PathName;if($p.StartsWith('"')){$exe=$p.Split('"')[1]}else{$exe=$p.Split(' ')[0]}
$c=Join-Path $env:ProgramData 'ssh\sshd_config';if($p -match '(?:^|\s)-f\s+(?:"([^"]+)"|(\S+))'){$c=if($Matches[1]){$Matches[1]}else{$Matches[2]}}
$o=[IO.File]::ReadAllText($c)
$n=[regex]::Replace($o,'(?m)^# ssh-link temp-password:.*\r?\n[ \t]*PasswordAuthentication[ \t]+yes[ \t]*(?:\r?\n[ \t]*AuthenticationMethods[ \t]+any[ \t]*)?(\r?\n|$)','')
$n=[regex]::Replace($n,'(?m)^# ssh-link temp-disabled: ([^\r\n]*)(?=\r?$)','$1')
if($n -ne $o){$tmp=$c+'.ssh-link-check';[IO.File]::WriteAllText($tmp,$n,(New-Object Text.UTF8Encoding $false));& $exe -t -f $tmp;$e=$LASTEXITCODE;Remove-Item $tmp;if($e){throw 'sshd -t failed'}
[IO.File]::WriteAllText($c,$n,(New-Object Text.UTF8Encoding $false))
$a=New-ScheduledTaskAction -Execute 'powershell.exe' -Argument '-NoProfile -Command "Start-Sleep 2;Restart-Service sshd -Force;Unregister-ScheduledTask -TaskName ssh-link-restart -Confirm:$false"'
Register-ScheduledTask -TaskName ssh-link-restart -Action $a -User SYSTEM -RunLevel Highest -Force|Out-Null;Start-ScheduledTask -TaskName ssh-link-restart}
'SSH-LINK-RESULT:'+(@{Restored=($n -ne $o)}|ConvertTo-Json -Compress)`

const firewallScript = `$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue';[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
try {
  $p=$env:SSH_LINK_FIREWALL_INPUT|ConvertFrom-Json
  switch($p.Operation) {
    'list' { $rules=@(Get-NetFirewallRule -PolicyStore ActiveStore -ErrorAction Stop|Where-Object {$_.Name -match 'SSH' -or $_.DisplayName -match 'SSH'}|Select-Object Name,Enabled,Direction,Action,Profile); @{Rules=$rules}|ConvertTo-Json -Depth 5 -Compress }
    'ensure' {
      $r=Get-NetFirewallRule -Name $p.Name -ErrorAction SilentlyContinue
      if($r){
        $pf=$r|Get-NetFirewallPortFilter;$af=$r|Get-NetFirewallAddressFilter
        if($r.Enabled -ne 'True' -or $r.Direction -ne 'Inbound' -or $r.Action -ne 'Allow' -or [string]$pf.LocalPort -ne [string]$p.Port -or [string]$pf.Protocol -notin @('TCP','6') -or @($af.RemoteAddress).Count -ne 1 -or [string]$af.RemoteAddress -notin @($p.Ip,($p.Ip+'/32'))){throw '同名规则与预期不同，拒绝覆盖。'}
        @{Created=$false}|ConvertTo-Json -Compress
      } else {
        New-NetFirewallRule -Name $p.Name -DisplayName ('SSH Link from '+$p.Ip) -Enabled True -Direction Inbound -Action Allow -Protocol TCP -LocalPort $p.Port -RemoteAddress $p.Ip -Profile Any|Out-Null
        @{Created=$true}|ConvertTo-Json -Compress
      }
    }
    'remove' { Remove-NetFirewallRule -Name $p.Name -ErrorAction Stop; @{Removed=$true}|ConvertTo-Json -Compress }
    default {throw '未知防火墙操作。'}
  }
} catch { [Console]::Error.WriteLine($_.Exception.Message);exit 1 }`
