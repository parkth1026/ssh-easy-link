import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';

export type Lang = 'zh' | 'en';

const STORAGE_KEY = 'sel.lang';

const EN_DICT: Record<string, string> = {
  // Brand & Navigation
  'SSH 简易连接': 'SSH Easy Link',
  '主导航': 'Main navigation',
  '我能连的电脑': 'My Connections',
  '别人连我': 'Incoming Access',
  '备份与恢复': 'Backups & Restore',
  '已保存的电脑': 'Saved computers',
  '正在加载': 'Loading',
  '外观主题': 'Appearance theme',
  '外观：自动': 'Theme: Auto',
  '外观：浅色': 'Theme: Light',
  '外观：深色': 'Theme: Dark',
  '自动': 'Auto',
  '浅色': 'Light',
  '深色': 'Dark',
  '语言': 'Language',

  // Status Pills
  '能连上': 'Connected',
  '端口已通': 'Port Open',
  '连不上': 'Unreachable',
  '免密失效': 'Auth Failed',
  '身份变了': 'Host Key Changed',
  '检查中': 'Checking',
  '还没测': 'Not Tested',

  // Host List View
  '这台电脑': 'This PC',
  '其他电脑': 'Remote PCs',
  '别的电脑': 'Other PCs',
  '全部测试': 'Test All',
  '连一台新电脑': 'Pair a Computer',
  '连接': 'Connect',
  '怎么修': 'Troubleshoot',
  '重新配对': 'Repair',
  '对比指纹': 'Compare Key',
  '原有配置': 'Manual Config',
  'ssh 配置里原有的（仅检查端口）': 'Existing SSH Config Entries (TCP Port Check Only)',
  '还没有连好的电脑': 'No paired computers yet',
  '一屏配好，约 2 分钟。': 'Set up passwordless SSH in about 2 minutes.',
  '正在读取配置……': 'Loading configuration…',
  '高级：这台电脑的钥匙': 'Advanced: Public Key on This PC',
  '这台电脑的公钥': 'Public key on this PC',
  '配对时放到对方电脑上的公钥；私钥只留本机。': 'Public key deployed during pairing; your private key never leaves this computer.',
  '复制公钥': 'Copy Public Key',
  '已复制': 'Copied',
  '打开文件夹': 'Open Folder',

  // Terminal Settings
  '本机终端': 'Local Terminal',
  '自动选择': 'Auto',
  '点击设置': 'Configure',
  '在这台电脑上用哪个程序启动 SSH？此设置对所有连接生效。': 'Choose which terminal launches SSH on this computer. Applies to all connections.',
  '推荐': 'Recommended',
  '按下方顺序选择第一个可用的环境。': 'Picks the first available terminal in the order below.',
  '本机找不到所选程序时会自动选择。登录后，命令由对方电脑的默认环境执行。': 'Falls back automatically if the selected terminal is unavailable. Remote commands run in the remote default shell.',
  '保存失败，请重试。': 'Failed to save. Please try again.',
  '取消': 'Cancel',
  '保存': 'Save',
  '保存中…': 'Saving…',

  // Disconnected
  '页面授权已失效': 'Session Authorization Expired',
  '无法连接本机服务': 'Cannot Connect to Local Service',
  '重新检测': 'Retry Now',

  // Pair Workspace & Remote Card
  '这台电脑（我）': 'This Computer (Local)',
  '对方电脑（要连的）': 'Target Computer (Remote)',
  '对方电脑': 'Target Computer',
  '目标主机': 'Target Host',
  '在这台填': 'Fill Here',
  '去这台操作': 'Run There',
  '连过去': 'Connect',
  '抄 A / B': 'Copy A / B',
  '以下全填【对方电脑】的信息': 'Enter the Target Computer details below',
  '对方地址 (IP)': 'Target Address (IP)',
  '可加 :端口': 'Optional :port',
  '对方登录账号': 'Target Username',
  '对照 B': 'From B',
  '对方登录密码': 'Target Password',
  '只用一次，不保存': 'Used once, never saved',
  '对方电脑的开机/登录密码': 'Login password of the target computer',
  '显示': 'Show',
  '隐藏': 'Hide',
  '连接名': 'Alias',
  '改名': 'Rename',
  '给它起个名字': 'Give this connection a name',
  '支持中文，如「办公室电脑」': 'e.g., office-pc or build-server',
  '高级：对方身份指纹（首次自动信任）': 'Advanced: Host Key Fingerprint (TOFU on first connect)',
  '连通后自动读取': 'Automatically read after connecting',
  '先填对方地址与账号': 'Enter target address & username first',
  '再填对方登录密码': 'Enter target password to continue',
  '开始配对': 'Start Pairing',
  '等待对方就绪': 'Waiting for target…',
  '已在对方跑完命令仍未变绿？': 'Already ran the command on the target?',
  '强制尝试一次': 'Try Connecting Anyway',
  '检测中': 'Checking',
  '检测中…': 'Checking…',
  '未就绪': 'Not Ready',
  '已就绪': 'Ready',
  '未连通': 'Unreachable',
  '✓ SSH 已就绪': '✓ SSH Ready',
  '先去这台操作': 'Run command there first',
  '看命令': 'Show Command',
  '对方系统': 'Target OS',
  '对方电脑操作': 'Target computer instructions',
  '在这台电脑填写对方信息': 'Enter target details on this computer',
  '点下面复制': 'Copy Command',
  '复制这行命令': 'Click copy below',
  '去对方粘贴': 'Paste on Target',
  '回车抄回': 'Run & Copy Back',
  '记下绿字 A / B': 'Note green A / B',
  '打开系统设置': 'Open Settings',
  '通用 → 共享': 'General → Sharing',
  '开「远程登录」': 'Enable Remote Login',
  '点 ⓘ 选所有用户': 'Click ⓘ -> Allow all users',
  '抄回填表': 'Fill Form',
  '记下 A 和 B': 'Note A and B',
  '复制命令': 'Copy Command',
  '已复制到剪贴板': 'Copied to clipboard',
  '对方窗口跑完会显示（示例）': 'Expected output on target (example)',
  '对方 Mac 窗口会显示（示例）': 'Expected output on target Mac (example)',
  '对方窗口跑完请核对': 'Verify output on target',
  '去对方 Mac 核对以下信息': 'Verify on target Mac',
  '→ 抄回左侧 A / B': '→ Enter A / B on the left',
  '已开 SSH？直接填对方 IP，自动检测并收起此卡': 'SSH already enabled? Just enter the target IP to auto-detect.',
  '地址和账号已保留，重输密码即可。': 'Address and username are kept; re-enter the password.',
  '复制问题详情': 'Copy Diagnostics',

  // Inbound & Backups Headers
  '需管理员': 'Admin Required',
  '旧版备份（v1 格式）': 'Legacy Backup (v1)',
};

function readInitialLang(): Lang {
  try {
    const queryLang = new URLSearchParams(window.location.search).get('lang');
    if (queryLang === 'en' || queryLang === 'zh') {
      return queryLang;
    }
    const stored = window.localStorage.getItem(STORAGE_KEY);
    if (stored === 'en' || stored === 'zh') {
      return stored;
    }
  } catch {}
  return 'zh';
}

interface I18nContextValue {
  lang: Lang;
  setLang: (next: Lang) => void;
  t: (zhText: string) => string;
}

const I18nContext = createContext<I18nContextValue>({
  lang: 'zh',
  setLang: () => {},
  t: text => text,
});

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(readInitialLang);

  useEffect(() => {
    document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN';
    document.title = lang === 'en' ? 'SSH Easy Link' : 'SSH 简易连接';
  }, [lang]);

  const value = useMemo<I18nContextValue>(
    () => ({
      lang,
      setLang: next => {
        setLangState(next);
        try {
          window.localStorage.setItem(STORAGE_KEY, next);
        } catch {}
      },
      t: zhText => (lang === 'en' ? (EN_DICT[zhText] ?? zhText) : zhText),
    }),
    [lang],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}
