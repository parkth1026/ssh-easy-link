// PowerShell that runs on the target through one SSH login (-EncodedCommand, so it works whether the target's default
// shell is cmd or PowerShell). Must stay Windows PowerShell 5.1 compatible and below cmd.exe's 8191-character limit.
// Text is identical to C# v2.1 Engine.RemoteScript / RestoreScript; `${BT}` is a PowerShell backtick.
const BT = '\x60';
export const RESULT_MARKER = 'SSH-LINK-RESULT:';
export const ERROR_MARKER = 'SSH-LINK-ERROR:';

// Finds the authorized_keys file sshd really uses for this account ($f) and whether serve left a temp-password marker ($tp).
const LOCATE = String.raw`$id=[Security.Principal.WindowsIdentity]::GetCurrent();$adm=([Security.Principal.WindowsPrincipal]$id).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
$f=Join-Path $env:USERPROFILE '.ssh\authorized_keys';$tp=$false
if($adm){$p=(Get-CimInstance Win32_Service -Filter "Name='sshd'").PathName;if($p.StartsWith('"')){$exe=$p.Split('"')[1]}else{$exe=$p.Split(' ')[0]}
$c=Join-Path $env:ProgramData 'ssh\sshd_config';if($p -match '(?:^|\s)-f\s+(?:"([^"]+)"|(\S+))'){$c=if($Matches[1]){$Matches[1]}else{$Matches[2]}}
$ct=[IO.File]::ReadAllText($c);$tp=$ct -match '(?m)^# ssh-link temp-(?:password|disabled):'
$a=(& $exe -T -f $c -C ('user='+$env:USERNAME+',host='+$env:COMPUTERNAME+',addr=127.0.0.1')|?{$_ -like 'authorizedkeysfile *'}) -replace '^authorizedkeysfile ',''
if($a -match 'administrators_authorized_keys' -or $ct -match '(?im)^[ \t]*AuthorizedKeysFile[ \t]+[^\r\n]*administrators_authorized_keys'){$f=Join-Path $env:ProgramData 'ssh\administrators_authorized_keys'}elseif($a -notmatch '^\.ssh[\\/]authorized_keys(\s|$)'){throw "非标准 AuthorizedKeysFile=$a"}}`;
const MATCHES_KEY = String.raw`$_.TrimStart() -notlike '#*' -and $_ -match ('(^|\s)'+[regex]::Escape($t)+'\s+'+[regex]::Escape($b)+'(\s|$)')`;
const HEAD = String.raw`$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue';[Console]::OutputEncoding=[Text.Encoding]::UTF8
try{
$k='@LINE@';$t='@TYPE@';$b='@BLOB@'`;

const fill = (script, key) => script.replace('@LINE@', () => key.line.replaceAll("'", "''")).replace('@TYPE@', () => key.type).replace('@BLOB@', () => key.blob)
  .replaceAll('@MARK@', RESULT_MARKER).replaceAll('@ERR@', ERROR_MARKER);

/** Adds our public key to the right authorized_keys file and tightens its ACL. */
export function remoteScript(key) {
  return fill(`${HEAD}
${LOCATE}
${String.raw`$d=Split-Path $f;if(!(Test-Path $d)){New-Item -ItemType Directory $d|Out-Null}
$o='';if(Test-Path $f){$o=[IO.File]::ReadAllText($f)}
$has=@($o -split "${BT}n"|?{${MATCHES_KEY}}).Count -gt 0
if(!$has){if(Test-Path $f){Copy-Item $f ($f+'.ssh-link-bak-'+(Get-Date -f yyyyMMddHHmmss))};$n=$o.TrimEnd("${BT}r","${BT}n");if($n){$n+="${BT}r${BT}n"};[IO.File]::WriteAllText($f,$n+$k+"${BT}r${BT}n",(New-Object Text.UTF8Encoding $false))}
$g=@('/grant','*S-1-5-32-544:F','/grant','*S-1-5-18:F');if($f -notmatch 'administrators_authorized_keys'){$g+=@('/grant',('*'+$id.User.Value+':F'))}
icacls $f /inheritance:r @g|Out-Null;if($LASTEXITCODE){throw 'icacls 设置授权文件权限失败'}
'@MARK@'+(@{User=$id.Name;Computer=[Net.Dns]::GetHostName();File=$f;Admin=$adm;Added=!$has;TempPassword=$tp}|ConvertTo-Json -Compress)
}catch{'@ERR@'+$_.Exception.Message;exit 1}`}`, key);
}

/** Removes our public key from the target's authorized_keys (connect remove --revoke-remote); keeps a .ssh-link-bak copy. */
export function revokeScript(key) {
  return fill(`${HEAD}
${LOCATE}
${String.raw`$o='';if(Test-Path $f){$o=[IO.File]::ReadAllText($f)}
$all=@($o -split "${BT}n");$keep=@($all|?{!(${MATCHES_KEY})});$removed=$all.Count-$keep.Count
if($removed){Copy-Item $f ($f+'.ssh-link-bak-'+(Get-Date -f yyyyMMddHHmmss));[IO.File]::WriteAllText($f,($keep -join "${BT}n"),(New-Object Text.UTF8Encoding $false))}
'@MARK@'+(@{User=$id.Name;Computer=[Net.Dns]::GetHostName();File=$f;Admin=$adm;Removed=$removed}|ConvertTo-Json -Compress)
}catch{'@ERR@'+$_.Exception.Message;exit 1}`}`, key);
}

/** Runs over the key login as admin: drops the temp-password marker and restarts sshd from a one-shot SYSTEM task. */
export function restoreScript() {
  return String.raw`$ErrorActionPreference='Stop';$p=(Get-CimInstance Win32_Service -Filter "Name='sshd'").PathName;if($p.StartsWith('"')){$exe=$p.Split('"')[1]}else{$exe=$p.Split(' ')[0]}
$c=Join-Path $env:ProgramData 'ssh\sshd_config';if($p -match '(?:^|\s)-f\s+(?:"([^"]+)"|(\S+))'){$c=if($Matches[1]){$Matches[1]}else{$Matches[2]}}
$o=[IO.File]::ReadAllText($c)
$n=[regex]::Replace($o,'(?m)^# ssh-link temp-password:.*\r?\n[ \t]*PasswordAuthentication[ \t]+yes[ \t]*(?:\r?\n[ \t]*AuthenticationMethods[ \t]+any[ \t]*)?(\r?\n|$)','')
$n=[regex]::Replace($n,'(?m)^# ssh-link temp-disabled: ([^\r\n]*)(?=\r?$)','$1')
if($n -ne $o){$tmp=$c+'.ssh-link-check';[IO.File]::WriteAllText($tmp,$n,(New-Object Text.UTF8Encoding $false));& $exe -t -f $tmp;$e=$LASTEXITCODE;Remove-Item $tmp;if($e){throw 'sshd -t failed'}
[IO.File]::WriteAllText($c,$n,(New-Object Text.UTF8Encoding $false))
$a=New-ScheduledTaskAction -Execute 'powershell.exe' -Argument '-NoProfile -Command "Start-Sleep 2;Restart-Service sshd -Force;Unregister-ScheduledTask -TaskName ssh-link-restart -Confirm:$false"'
Register-ScheduledTask -TaskName ssh-link-restart -Action $a -User SYSTEM -RunLevel Highest -Force|Out-Null;Start-ScheduledTask -TaskName ssh-link-restart}
'@MARK@'+(@{Restored=($n -ne $o)}|ConvertTo-Json -Compress)`.replaceAll('@MARK@', RESULT_MARKER);
}

export const encodePowerShell = script => Buffer.from(script, 'utf16le').toString('base64');
export const encodedCommand = script => 'powershell -NoProfile -NonInteractive -EncodedCommand ' + encodePowerShell(script);

/** The last SSH-LINK-RESULT JSON (parsed) and SSH-LINK-ERROR text a remote script printed, each or null. */
export function remoteResult(stdout) {
  const lines = (stdout ?? '').split('\n').map(l => l.trim());
  const result = lines.findLast(l => l.startsWith(RESULT_MARKER)), error = lines.findLast(l => l.startsWith(ERROR_MARKER));
  return { result: result ? JSON.parse(result.slice(RESULT_MARKER.length)) : null, error: error ? error.slice(ERROR_MARKER.length) : null };
}

/** Fixed firewall adapter (C# WindowsHost.Firewall). Input arrives as JSON in an environment variable, never as code. */
export const FIREWALL_SCRIPT = String.raw`$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue';[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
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
} catch { [Console]::Error.WriteLine($_.Exception.Message);exit 1 }`;
