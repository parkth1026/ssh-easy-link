Add-Type -Namespace W -Name C -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool OpenClipboard(System.IntPtr h);
[DllImport("user32.dll")] public static extern bool CloseClipboard();
[DllImport("user32.dll")] public static extern uint EnumClipboardFormats(uint f);
[DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClipboardFormatName(uint f, System.Text.StringBuilder sb, int n);
'@
$names=@{1='CF_TEXT';7='CF_OEMTEXT';13='CF_UNICODETEXT';16='CF_LOCALE'}
[void][W.C]::OpenClipboard([IntPtr]::Zero); $f=0; $out=@()
while(($f=[W.C]::EnumClipboardFormats($f)) -ne 0){ $sb=New-Object System.Text.StringBuilder 256; [void][W.C]::GetClipboardFormatName($f,$sb,256); $n= if($sb.Length){$sb.ToString()}elseif($names[[int]$f]){$names[[int]$f]}else{"#$f"}; $out+=$n }
[void][W.C]::CloseClipboard(); $out -join ', '
