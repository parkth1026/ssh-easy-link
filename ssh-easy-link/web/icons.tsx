import type { ReactNode } from 'react';
import { useI18n } from './i18n';
import type { HostOS } from './types';

export type IconName =
  | 'link'
  | 'out'
  | 'in'
  | 'archive'
  | 'win'
  | 'laptop'
  | 'server'
  | 'term'
  | 'chev'
  | 'back'
  | 'copy'
  | 'check'
  | 'x'
  | 'plus'
  | 'pulse'
  | 'edit'
  | 'trash'
  | 'shield'
  | 'key'
  | 'alert'
  | 'info'
  | 'file'
  | 'undo'
  | 'eye'
  | 'sun'
  | 'moon';

const ICON_PATHS: Record<IconName, ReactNode> = {
  link: (
    <>
      <path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7" />
      <path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7" />
    </>
  ),
  out: (
    <>
      <rect x="2" y="4" width="14" height="10" rx="2" />
      <path d="M6 18h6M9 14v4" />
      <path d="M15 9h7m-3-3 3 3-3 3" />
    </>
  ),
  in: (
    <>
      <rect x="8" y="4" width="14" height="10" rx="2" />
      <path d="M12 18h6M15 14v4" />
      <path d="M2 9h7M6 6l3 3-3 3" />
    </>
  ),
  archive: (
    <>
      <rect x="3" y="4" width="18" height="4" rx="1" />
      <path d="M5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8M10 12h4" />
    </>
  ),
  win: (
    <path
      d="M4 5.5 11 4.5v7H4zM13 4.2 20 3v8.5h-7zM4 12.5h7v7l-7-1zM13 12.5h7V21l-7-1.2z"
      fill="currentColor"
      stroke="none"
    />
  ),
  laptop: (
    <>
      <rect x="4" y="5" width="16" height="11" rx="2" />
      <path d="M2 19h20" />
    </>
  ),
  server: (
    <>
      <rect x="3" y="4" width="13" height="11" rx="2" />
      <path d="M7 19h5M9.5 15v4" />
      <rect x="17.5" y="5" width="4" height="14" rx="1" />
      <path d="M19.5 8.5h.01" />
    </>
  ),
  term: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="m7 9 3 3-3 3M12 15h5" />
    </>
  ),
  chev: <path d="m9 6 6 6-6 6" />,
  back: <path d="M15 6l-6 6 6 6" />,
  copy: (
    <>
      <rect x="9" y="9" width="12" height="12" rx="2" />
      <path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1" />
    </>
  ),
  check: <path d="M5 12.5 10 17 19 7" />,
  x: <path d="M6 6l12 12M18 6 6 18" />,
  plus: <path d="M12 5v14M5 12h14" />,
  pulse: <path d="M3 12h4l2-6 4 12 2-6h6" />,
  edit: (
    <>
      <path d="M4 20h4L19 9l-4-4L4 16z" />
      <path d="m13.5 6.5 4 4" />
    </>
  ),
  trash: <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" />,
  shield: <path d="M12 3 5 6v5c0 4.5 3 8.5 7 10 4-1.5 7-5.5 7-10V6z" />,
  key: (
    <>
      <circle cx="8" cy="15" r="4" />
      <path d="m11 12 9-9M17 6l3 3M15 8l2 2" />
    </>
  ),
  alert: (
    <>
      <path d="M12 3 2 20h20z" />
      <path d="M12 10v4M12 17.5v.01" />
    </>
  ),
  info: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5M12 8v.01" />
    </>
  ),
  file: (
    <>
      <path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8z" />
      <path d="M14 3v5h5" />
    </>
  ),
  undo: (
    <>
      <path d="M9 14 4 9l5-5" />
      <path d="M4 9h10a6 6 0 0 1 0 12h-3" />
    </>
  ),
  eye: (
    <>
      <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" />
      <circle cx="12" cy="12" r="3" />
    </>
  ),
  sun: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
    </>
  ),
  moon: <path d="M21 12.8A9 9 0 1 1 11.2 3 7 7 0 0 0 21 12.8z" />,
};

export function Icon({ name, className = 'i' }: { name: IconName; className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
      {ICON_PATHS[name]}
    </svg>
  );
}

const OS_META: Record<'windows' | 'macos' | 'linux', [string, IconName]> = {
  windows: ['Windows', 'win'],
  macos: ['Mac', 'laptop'],
  linux: ['Linux', 'term'],
};

export function getOsMeta(os: HostOS): [string, IconName] {
  if (os && os in OS_META) {
    return OS_META[os];
  }
  return ['其他电脑', 'server'];
}

export function OsBadge({ os }: { os: HostOS }) {
  const { t } = useI18n();
  const [title, glyph] = getOsMeta(os);
  return (
    <span className="os" title={t(title)}>
      <Icon name={glyph} />
    </span>
  );
}
