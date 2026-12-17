import {test, expect, HOSTS, ALIASES, QUICK} from './fixtures.mjs';

const name = (page, label) => page.getByRole('button', {name: label, exact:true});
const title = (page, label) => page.getByRole('heading', {name: label, exact:true});
const card = (page, alias) => page.locator('.hcard').filter({
  has: page.getByRole('link', {name: alias, exact:true}),
});
const quickButton = page => name(page, '全部测试');
const row = (Stage, State, Detail) => ({Stage, State, Detail});
const report = (action, executed, rows, meta = {}) => ({
  SchemaVersion:2, Version:'0.3.0', Role:'connect', Action:action,
  Machine:'DEMO-PC', User:'xiaoming', Time:'2026-12-09T14:02:11+08:00',
  Executed:executed, Success:!rows.some(r => r.State === 'FAIL'), Rows:rows, Meta:meta,
});
const success = alias => report('test', true, [
  row('ssh -G','PASS','配置有效'), row('TCP','PASS','端口已通'),
  row('主机校验','PASS','主机指纹一致'), row('公钥认证','PASS','免密登录'),
  row('whoami','PASS','xiaoming'), row('hostname','PASS','DEMO-PC'), row('SFTP 子系统','PASS','SFTP v3 握手成功，未测试写入权限。'),
], {Alias:alias});
const plan = (action, ...lines) => report(action, false, lines.map(s => row('变更计划','PLAN',s)), {needsAdmin:false});
const fingerprints = {
  old:'SHA256:q3Vb8w1mK0x9Yt2Lr7cZpN4eHs6aFjD5uGi8oQwE1kU',
  new:'SHA256:Lk4n0Q8sZp2Wv5Rr1Yd7Ht3Gc6Bm9Xe2Ja0Uf8Ko5Ni',
};

async function blockExternalRequests(page, app) {
  const attemptedExternalOrigins = [];
  const isExternal = url => /^https?:\/\//.test(url) && new URL(url).origin !== app.baseUrl;
  await page.context().route('**/*', route => {
    if (isExternal(route.request().url())) return route.abort('internetdisconnected');
    return route.continue();
  });
  page.on('request', req => { if (isExternal(req.url())) attemptedExternalOrigins.push(new URL(req.url()).origin); });
  return attemptedExternalOrigins;
}

function assertSingleHorizontalNavRow(boxes, width) {
  expect(Math.max(...boxes.map(b => b.top))).toBeLessThan(Math.min(...boxes.map(b => b.bottom)));
  expect(boxes[0].left).toBeLessThan(boxes[1].left);
  expect(boxes[1].left).toBeLessThan(boxes[2].left);
  expect(boxes[2].right).toBeLessThanOrEqual(width);
}

async function assertNoHorizontalScroll(page) {
  const overflow = await page.evaluate(() => {
    const roots = new Set([document.documentElement, document.body, ...document.querySelectorAll('main, aside, dialog[open]')]);
    for (const el of document.querySelectorAll('*')) {
      if (['auto','scroll'].includes(getComputedStyle(el).overflowX)) roots.add(el);
    }
    return [...roots].filter(el => el.getClientRects().length && el.scrollWidth > el.clientWidth + 1)
      .map(el => ({tag:el.tagName.toLowerCase(), className:String(el.className), excess:el.scrollWidth - el.clientWidth}));
  });
  expect(overflow).toEqual([]);
}

async function assertShellLayout(page, width) {
  const nav = page.locator('nav[aria-label="主导航"]');
  const links = nav.locator('a');
  await expect(links).toHaveCount(3);
  for (const link of [nav.getByRole('link',{name:/我能连的电脑/,includeHidden:true}),nav.getByRole('link',{name:'别人连我',exact:true,includeHidden:true}),nav.getByRole('link',{name:'备份与恢复',exact:true,includeHidden:true})]) {
    await expect(link).toBeVisible();
  }
  const boxes = await links.evaluateAll(els => els.map(el => {
    const r = el.getBoundingClientRect();
    return {top:r.top, bottom:r.bottom, left:r.left, right:r.right};
  }));
  const side = page.locator('aside');
  const main = page.locator('main');
  await expect(side).toBeVisible();
  const sideBox = await side.boundingBox(), mainBox = await main.boundingBox();
  if (width < 960) {
    assertSingleHorizontalNavRow(boxes, width);
    const viewportWidth = await page.evaluate(() => document.documentElement.clientWidth);
    expect(sideBox.width).toBeGreaterThanOrEqual(viewportWidth - 1);
    await expect(side.getByText('192.0.2.100', {exact:false})).toBeVisible();
    await expect(side.getByRole('button',{name:/切换外观/,includeHidden:true})).toBeVisible();
  } else {
    expect(boxes[0].bottom).toBeLessThanOrEqual(boxes[1].top + 1);
    expect(boxes[1].bottom).toBeLessThanOrEqual(boxes[2].top + 1);
    expect(sideBox.x + sideBox.width).toBeLessThanOrEqual(mainBox.x + 1);
    await expect(side.getByRole('group',{name:'外观主题',includeHidden:true})).toBeVisible();
  }
}

async function assertEmbeddedHeadingFont(page) {
  const fontLoaded = await page.evaluate(async () => {
    await document.fonts.ready;
    const heading = [...document.querySelectorAll('h1')].find(h => h.textContent.trim() === '我能连的电脑');
    if (!heading) return false;
    const primary = getComputedStyle(heading).fontFamily.split(',')[0].trim().replace(/^['"]|['"]$/g,'');
    return [...document.fonts].some(face => face.family.replace(/^['"]|['"]$/g,'') === primary && face.status === 'loaded')
      && document.fonts.check(getComputedStyle(heading).fontWeight + ' ' + getComputedStyle(heading).fontSize + ' "' + primary + '"', heading.textContent);
  });
  expect(fontLoaded).toBe(true);
}

async function capture(page, testInfo, scene, width) {
  await page.evaluate(() => document.fonts.ready);
  await assertNoHorizontalScroll(page);
  await assertShellLayout(page, width);
  await page.screenshot({path:testInfo.outputPath(scene + '-' + width + 'x800.png'), animations:'disabled'});
}

for (const width of [1280, 700]) {
  test('AC-006 全部 O1–O14 与 S1 在 ' + width + '×800 离线呈现且无横向滚动', async ({page, app}, testInfo) => {
    test.setTimeout(90_000);
    const external = await blockExternalRequests(page, app);
    await page.setViewportSize({width,height:800});
    await page.emulateMedia({colorScheme:'light'});
    app.setHosts(HOSTS);
    app.setQuick(QUICK,{hold:true});
    app.setTest(ALIASES.ok, success(ALIASES.ok));

    const back = async () => {
      await name(page,'我能连的电脑').click();
      await expect(title(page,'我能连的电脑')).toBeVisible();
      await expect(quickButton(page)).toBeEnabled();
    };
    const detail = async alias => {
      await card(page,alias).getByRole('link',{name:alias,exact:true}).click();
      await expect(title(page,alias)).toBeVisible();
    };
    const modal = async label => {
      const dlg = page.getByRole('dialog');
      await expect(dlg).toBeVisible();
      await expect(dlg.getByRole('heading',{name:label})).toBeVisible();
      return dlg;
    };
    const cancel = async (dlg, label = '取消') => {
      await dlg.getByRole('button',{name:label,exact:true}).click();
      await expect(dlg).not.toBeVisible();
    };

    await test.step('O12 → O1：真实自动快速检查状态与独立卡片列表', async () => {
      await app.open(page);
      await expect(title(page,'我能连的电脑')).toBeVisible();
      await expect(quickButton(page)).toBeDisabled();
      await expect(page.locator('.hcard')).toHaveCount(HOSTS.length);
      await expect(card(page,ALIASES.ok).getByText('检查中',{exact:true})).toBeVisible();
      await assertEmbeddedHeadingFont(page);
      await capture(page,testInfo,'O12',width);
      app.releaseQuick();
      await expect(quickButton(page)).toBeEnabled();
      await expect(card(page,ALIASES.ok).getByText('能连上',{exact:true})).toBeVisible();
      await expect(card(page,ALIASES.down).getByText('连不上',{exact:true})).toBeVisible();
      await expect(card(page,ALIASES.auth).getByText('免密失效',{exact:true})).toBeVisible();
      await expect(card(page,ALIASES.changed).getByText('身份变了',{exact:true})).toBeVisible();
      await expect(card(page,ALIASES.rawOpen).getByText('端口已通',{exact:true})).toBeVisible();
      await expect(card(page,ALIASES.rawDown).getByText('连不上',{exact:true})).toBeVisible();
      await capture(page,testInfo,'O1',width);
    });

    await test.step('O2 / O3：通过时折叠；按再测一次进入正在测试', async () => {
      await detail(ALIASES.ok);
      await name(page,'再测一次').click();
      await expect(page.getByText('6 项检查全部通过',{exact:true})).toBeVisible();
      await capture(page,testInfo,'O2',width);
      app.setTest(ALIASES.ok,success(ALIASES.ok),{hold:true});
      await name(page,'再测一次').click();
      await expect(page.getByText('正在测试……',{exact:true})).toBeVisible();
      await expect(name(page,'再测一次')).toBeDisabled();
      await capture(page,testInfo,'O3',width);
      app.releaseTest();
      await expect(page.getByText('6 项检查全部通过',{exact:true})).toBeVisible();
    });

    await test.step('O6 / O7 / O9：修改与删除弹窗，保留确认流程', async () => {
      app.setPlan(ALIASES.ok,'rename',{status:400,body:{error:{code:'INVALID_FIELD',message:'名字已被占用，请换一个。',fields:{newAlias:'名字已被占用，请换一个。'}}}});
      await page.getByRole('button',{name:'修改',exact:true}).nth(0).click();
      let dlg = await modal('给这台电脑改名');
      await dlg.getByLabel('新名字').fill(ALIASES.rawOpen);
      await expect(dlg.getByText('名字已被占用，请换一个。',{exact:true})).toBeVisible();
      await expect(dlg.getByRole('button',{name:'改名',exact:true})).toBeDisabled();
      await capture(page,testInfo,'O6',width);
      await cancel(dlg);

      app.setPlan(ALIASES.ok,'edit',plan('edit','更新 ~/.ssh/config（改前自动备份）','保存后自动测试；改地址会重新核对指纹'));
      await page.getByRole('button',{name:'修改',exact:true}).nth(1).click();
      dlg = await modal('修改对方连接信息');
      await expect(dlg.getByLabel('端口',{exact:true})).toBeVisible();
      await expect(dlg.getByText('保存后自动测试；改地址会重新核对指纹',{exact:true})).toBeVisible();
      await capture(page,testInfo,'O7',width);
      await cancel(dlg);

      app.setPlan(ALIASES.ok,'remove',plan('remove','从 ~/.ssh/config 删掉该连接','从 known_hosts 删掉其指纹（先自动备份）'));
      await name(page,'删除').click();
      dlg = await modal('删除「'+ALIASES.ok+'」？');
      await expect(dlg.getByRole('checkbox',{name:'同时收回放在对方电脑上的钥匙（推荐）'})).toBeChecked();
      await expect(dlg.getByRole('button',{name:'取消',exact:true})).toBeFocused();
      await capture(page,testInfo,'O9',width);
      await cancel(dlg);
      await back();
    });

    await test.step('O4：连不上，展示就地修复入口', async () => {
      await detail(ALIASES.down);
      await expect(name(page,'改地址')).toBeVisible();
      await expect(page.getByText('对方可能关机或换了 IP。',{exact:true})).toBeVisible();
      await capture(page,testInfo,'O4',width);
      await back();
    });

    await test.step('O13 / O14：免密失效及重新配对计划，不提供任何密码', async () => {
      await detail(ALIASES.auth);
      await expect(page.getByText('对方不认这台电脑的钥匙了',{exact:true})).toBeVisible();
      await capture(page,testInfo,'O13',width);
      app.setPlan(ALIASES.auth,'repair',plan('repair','重新放入公钥并修复权限','免密复测通过后自动关回临时密码登录'));
      await name(page,'重新配对').click();
      const dlg = await modal('重新配对「'+ALIASES.auth+'」');
      await expect(dlg.getByPlaceholder('只用一次，不保存')).toHaveAttribute('type','password');
      await expect(dlg.getByText('重新放入公钥并修复权限',{exact:true})).toBeVisible();
      await capture(page,testInfo,'O14',width);
      await cancel(dlg);
      await back();
    });

    await test.step('O8：状态变化触发指纹确认弹窗', async () => {
      app.setFingerprint(ALIASES.changed, fingerprints);
      app.setPlan(ALIASES.changed,'retrust',plan('retrust','替换 known_hosts 中的指纹（改前自动备份）'));
      await card(page,ALIASES.changed).getByRole('button',{name:/指纹|身份/}).click();
      const dlg = await modal('对方电脑的身份变了');
      await expect(dlg.getByRole('button',{name:'信任新身份',exact:true})).toBeDisabled();
      await expect(dlg.getByRole('button',{name:'先不连',exact:true})).toBeFocused();
      await capture(page,testInfo,'O8',width);
      await cancel(dlg,'先不连');
      await page.getByRole('navigation',{name:'主导航'}).getByRole('link',{name:/我能连的电脑/}).click();
      await expect(title(page,'我能连的电脑')).toBeVisible();
      await expect(quickButton(page)).toBeEnabled();
    });

    await test.step('O5 / O10：手写只读配置及接管计划', async () => {
      await detail(ALIASES.rawOpen);
      await expect(page.getByText('原有手写配置（只读）',{exact:true})).toBeVisible();
      await capture(page,testInfo,'O5',width);
      app.setPlan(ALIASES.rawOpen,'adopt',plan('adopt','移入 ~/.ssh/config 本程序管理区，内容不变（先自动备份）'));
      await name(page,'交给本程序管理').click();
      const dlg = await modal('交给本程序管理「'+ALIASES.rawOpen+'」？');
      await expect(dlg.getByRole('button',{name:'取消',exact:true})).toBeFocused();
      await capture(page,testInfo,'O10',width);
      await cancel(dlg);

      app.setHosts([]);
      app.setQuick([]);
      await back();
      await expect(title(page,'还没有连好的电脑')).toBeVisible();
      await capture(page,testInfo,'O11',width);
    });

    await test.step('S1：真实服务停止后当前页兜底', async () => {
      app.setHosts(HOSTS);
      app.setQuick(QUICK);
      await app.open(page);
      await expect(quickButton(page)).toBeEnabled();
      await app.stop();
      await expect(title(page,'无法连接本机服务')).toBeVisible();
      await capture(page,testInfo,'S1',width);
    });
    expect(external).toEqual([]);
  });
}

const bodyColor = page => page.evaluate(() => getComputedStyle(document.body).backgroundColor);

test('AC-006 自动／浅色／深色三态在全屏与半屏真实生效', async ({page, app}, testInfo) => {
  const external = await blockExternalRequests(page,app);
  await page.setViewportSize({width:1280,height:800});
  await page.emulateMedia({colorScheme:'light'});
  await app.open(page);
  await expect(title(page,'我能连的电脑')).toBeVisible();
  const theme = page.getByRole('group',{name:'外观主题'});
  const auto = theme.getByRole('button',{name:'自动',exact:true});
  const light = theme.getByRole('button',{name:'浅色',exact:true});
  const dark = theme.getByRole('button',{name:'深色',exact:true});
  await auto.click();
  await expect(auto).toHaveAttribute('aria-pressed','true');
  const lightColor = await bodyColor(page);
  await page.emulateMedia({colorScheme:'dark'});
  await expect.poll(() => bodyColor(page)).not.toBe(lightColor);
  const darkColor = await bodyColor(page);
  await light.click();
  await expect(light).toHaveAttribute('aria-pressed','true');
  await expect.poll(() => bodyColor(page)).toBe(lightColor);
  await capture(page,testInfo,'theme-light',1280);
  await page.emulateMedia({colorScheme:'light'});
  await dark.click();
  await expect(dark).toHaveAttribute('aria-pressed','true');
  await expect.poll(() => bodyColor(page)).toBe(darkColor);
  await capture(page,testInfo,'theme-dark',1280);
  await auto.click();
  await expect(auto).toHaveAttribute('aria-pressed','true');
  await expect.poll(() => bodyColor(page)).toBe(lightColor);
  await capture(page,testInfo,'theme-auto',1280);

  await page.setViewportSize({width:700,height:800});
  const mini = page.getByRole('button',{name:/切换外观/});
  await expect(mini).toHaveAccessibleName(/当前：自动/);
  await mini.click();
  await expect(mini).toHaveAccessibleName(/当前：浅色/);
  await expect.poll(() => bodyColor(page)).toBe(lightColor);
  await capture(page,testInfo,'theme-light',700);
  await mini.click();
  await expect(mini).toHaveAccessibleName(/当前：深色/);
  await expect.poll(() => bodyColor(page)).toBe(darkColor);
  await capture(page,testInfo,'theme-dark',700);
  await mini.click();
  await expect(mini).toHaveAccessibleName(/当前：自动/);
  await expect.poll(() => bodyColor(page)).toBe(lightColor);
  await page.emulateMedia({colorScheme:'dark'});
  await expect.poll(() => bodyColor(page)).toBe(darkColor);
  await capture(page,testInfo,'theme-auto-dark-system',700);
  expect(external).toEqual([]);
});
