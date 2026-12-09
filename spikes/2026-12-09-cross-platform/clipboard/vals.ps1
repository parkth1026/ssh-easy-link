[Console]::OutputEncoding=[Text.Encoding]::UTF8
Add-Type -Namespace W -Name D -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool OpenClipboard(System.IntPtr h);
[DllImport("user32.dll")] public static extern bool CloseClipboard();
[DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern uint RegisterClipboardFormat(string s);
[DllImport("user32.dll")] public static extern System.IntPtr GetClipboardData(uint f);
[DllImport("kernel32.dll")] public static extern System.IntPtr GlobalLock(System.IntPtr h);
[DllImport("kernel32.dll")] public static extern bool GlobalUnlock(System.IntPtr h);
'@
[void][W.D]::OpenClipboard([IntPtr]::Zero)
foreach($n in 'CanIncludeInClipboardHistory','CanUploadToCloudClipboard','ExcludeClipboardContentFromMonitorProcessing'){ $h=[W.D]::GetClipboardData([W.D]::RegisterClipboardFormat($n)); if($h -eq [IntPtr]::Zero){"$n=<absent>"}else{$p=[W.D]::GlobalLock($h); "$n=" + [Runtime.InteropServices.Marshal]::ReadInt32($p); [void][W.D]::GlobalUnlock($h)} }
[void][W.D]::CloseClipboard()
"text=" + (Get-Clipboard -Raw)
