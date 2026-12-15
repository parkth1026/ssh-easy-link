import { useEffect, useRef, useState } from 'react';
import type { ApiClient } from './api';
import { useI18n } from './i18n';
import { Icon } from './icons';
import type { TerminalShell } from './types';

const labels: Record<TerminalShell, string> = {
  auto: '自动选择',
  pwsh: 'PowerShell 7',
  powershell: 'Windows PowerShell',
  gitbash: 'Git Bash',
  cmd: 'CMD',
};

export function TerminalSettings({ api, notify }: { api: ApiClient; notify: (text: string) => void }) {
  const { lang, t } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const [saved, setSaved] = useState<TerminalShell | null>(null);
  const [supported, setSupported] = useState(false);
  const [choice, setChoice] = useState<TerminalShell>('auto');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    function refresh() {
      if (dialog.current?.open) return;
      api.getShell().then(({ shell, supported }) => {
        if (active && !dialog.current?.open) {
          setSupported(supported);
          setSaved(shell);
        }
      }).catch(() => {
        if (active) setSaved(null);
      });
    }
    refresh();
    window.addEventListener('focus', refresh);
    return () => {
      active = false;
      window.removeEventListener('focus', refresh);
    };
  }, [api]);

  async function save() {
    setSaving(true);
    setError('');
    try {
      const { shell } = await api.saveShell(choice);
      setSaved(shell);
      dialog.current?.close();
      notify(`已保存本机终端 · ${labels[shell]}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败，请重试。');
    } finally {
      setSaving(false);
    }
  }

  if (!supported) return null;
  const current = saved ? t(labels[saved]) : t('点击设置');
  return (
    <>
      <button
        className="shell-trigger"
        type="button"
        aria-label={lang === 'en' ? `Local Terminal, ${current}` : `本机终端，${current}`}
        title={`${t('本机终端')} · ${current}`}
        aria-haspopup="dialog"
        onClick={() => {
          setError('');
          setChoice(saved ?? 'auto');
          dialog.current?.showModal();
        }}
      >
        <Icon name="term" />
        <span>{t('本机终端')}</span>
        <b>{current}</b>
        <Icon name="chev" />
      </button>
      <dialog className="shell-settings" ref={dialog} aria-labelledby="shell-title"
        onCancel={event => { if (saving) event.preventDefault(); }}>
        <header>
          <h2 id="shell-title">{t('本机终端')}</h2>
          <p>{t('在这台电脑上用哪个程序启动 SSH？此设置对所有连接生效。')}</p>
        </header>
        <div className="body">
          <div className="shell-options" role="radiogroup" aria-labelledby="shell-title">
            {(Object.keys(labels) as TerminalShell[]).map(value => (
              <label key={value}>
                <input type="radio" name="shell" value={value} checked={choice === value}
                  disabled={saving} onChange={() => setChoice(value)} />
                <span>
                  {t(labels[value])}
                  {value === 'auto' && <em>{t('推荐')}</em>}
                  {value === 'auto' && <small>{t('按下方顺序选择第一个可用的环境。')}</small>}
                </span>
              </label>
            ))}
          </div>
          <p>{t('本机找不到所选程序时会自动选择。登录后，命令由对方电脑的默认环境执行。')}</p>
          {error && <p role="alert">{t(error)}</p>}
        </div>
        <footer>
          <button type="button" className="btn" disabled={saving} onClick={() => dialog.current?.close()}>{t('取消')}</button>
          <button type="button" className="btn pri" disabled={saving || choice === saved}
            onClick={() => void save()}>{saving ? t('保存中…') : t('保存')}</button>
        </footer>
      </dialog>
    </>
  );
}
