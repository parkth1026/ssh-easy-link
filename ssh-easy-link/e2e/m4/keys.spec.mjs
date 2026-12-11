import {
  test,
  expect,
  KEY_PAIR,
  KEY_MANUAL,
  SAMPLE_NEW_PUBKEY,
  SAMPLE_FILE_PUBKEY,
} from './fixtures.mjs';

test('AC-003 I5 添加对方公钥（粘贴）：非法公钥原位拦截，合法公钥展示带盾牌计划并添加进列表', async ({ page, app }) => {
  await app.openInbound(page);
  await expect(page.getByRole('heading', { name: '能免密连进来的电脑（2）', exact: true })).toBeVisible();
  await expect(page.getByText(KEY_PAIR.comment, { exact: true })).toBeVisible();
  await expect(page.getByText(/本程序配对/)).toBeVisible();
  await expect(page.getByText(KEY_MANUAL.comment, { exact: true })).toBeVisible();
  await expect(page.getByText(/手动添加/)).toBeVisible();

  await page.getByRole('button', { name: '添加钥匙', exact: true }).click();
  const dlg = page.getByRole('dialog');
  await expect(dlg).toBeVisible();
  await expect(dlg.getByRole('heading', { name: '添加对方公钥', exact: true })).toBeVisible();

  const textarea = dlg.getByLabel('对方发来的公钥（一整行）');
  const addBtn = dlg.getByRole('button', { name: '添加', exact: true });
  await expect(textarea).toBeFocused();

  await textarea.fill('not-a-valid-openssh-key');
  await expect(textarea).toHaveAttribute('aria-invalid', 'true');
  await expect(addBtn).toBeDisabled();
  expect(app.applyCallsFor('POST', '/api/local/keys')).toHaveLength(0);

  await textarea.fill(SAMPLE_NEW_PUBKEY);
  await expect(textarea).not.toHaveAttribute('aria-invalid', 'true');
  await expect(dlg.locator('.plan li')).toHaveText([
    '追加到 administrators_authorized_keys 并修权限（先备份）',
  ]);
  await expect(dlg.getByText('需要管理员权限。', { exact: true })).toBeVisible();
  await expect(addBtn).toBeEnabled();

  await addBtn.click();
  await expect(dlg).toBeHidden();
  expect(app.applyCallsFor('POST', '/api/local/keys')).toHaveLength(1);
  expect(app.applyCallsFor('POST', '/api/local/keys')[0].body).toEqual({
    publicKey: SAMPLE_NEW_PUBKEY,
    apply: true,
  });

  await expect(page.getByRole('heading', { name: '能免密连进来的电脑（3）', exact: true })).toBeVisible();
  await expect(page.getByText('dev@WORKSTATION', { exact: true })).toBeVisible();
});

test('AC-003 I5 添加对方公钥（选 .pub 文件）：从文件读取公钥并走同一带盾牌计划确认闭环', async ({ page, app }) => {
  await app.openInbound(page);
  await page.getByRole('button', { name: '添加钥匙', exact: true }).click();

  const dlg = page.getByRole('dialog');
  await expect(dlg).toBeVisible();

  const chooserPromise = page.waitForEvent('filechooser');
  await dlg.getByRole('button', { name: '从文件选择…', exact: true }).click();
  const chooser = await chooserPromise;
  await chooser.setFiles({
    name: 'id_ed25519.pub',
    mimeType: 'text/plain',
    buffer: Buffer.from(`${SAMPLE_FILE_PUBKEY}\n`, 'utf8'),
  });

  const textarea = dlg.getByLabel('对方发来的公钥（一整行）');
  await expect(textarea).toHaveValue(SAMPLE_FILE_PUBKEY);
  await expect(dlg.locator('.plan li')).toHaveText([
    '追加到 administrators_authorized_keys 并修权限（先备份）',
  ]);

  const addBtn = dlg.getByRole('button', { name: '添加', exact: true });
  await expect(addBtn).toBeEnabled();
  await addBtn.click();
  await expect(dlg).toBeHidden();

  await expect(page.getByRole('heading', { name: '能免密连进来的电脑（3）', exact: true })).toBeVisible();
  await expect(page.getByText('ops@JUMP-BOX', { exact: true })).toBeVisible();
});

test('AC-003 I6 删除授权钥匙：默认聚焦取消，取消不改动，确认后按 URL 编码指纹删除（含 + 与 /）', async ({ page, app }) => {
  await app.openInbound(page);
  const deletePath = `/api/local/keys/${KEY_PAIR.fingerprint}`;

  const trashBtn = page.getByRole('button', { name: `删除 ${KEY_PAIR.comment} 的钥匙`, exact: true });
  await trashBtn.click();

  let dlg = page.getByRole('dialog');
  await expect(dlg).toBeVisible();
  await expect(dlg.getByRole('heading', { name: `删除「${KEY_PAIR.comment}」的钥匙？`, exact: true })).toBeVisible();
  await expect(dlg.locator('.plan li')).toHaveText([
    '从 administrators_authorized_keys 删除并修权限（先备份）',
  ]);
  await expect(dlg.getByText('需要管理员权限。', { exact: true })).toBeVisible();
  await expect(dlg.getByRole('button', { name: '取消', exact: true })).toBeFocused();

  await dlg.getByRole('button', { name: '取消', exact: true }).click();
  await expect(dlg).toBeHidden();
  expect(app.applyCallsFor('DELETE', deletePath)).toHaveLength(0);
  await expect(page.getByText(KEY_PAIR.comment, { exact: true })).toBeVisible();

  await trashBtn.click();
  dlg = page.getByRole('dialog');
  await expect(dlg).toBeVisible();
  await dlg.getByRole('button', { name: '删除', exact: true }).click();
  await expect(dlg).toBeHidden();

  expect(app.applyCallsFor('DELETE', deletePath)).toHaveLength(1);
  await expect(page.getByRole('heading', { name: '能免密连进来的电脑（1）', exact: true })).toBeVisible();
  await expect(page.getByText(KEY_PAIR.comment, { exact: true })).toHaveCount(0);
  await expect(page.getByText(KEY_MANUAL.comment, { exact: true })).toBeVisible();
});
