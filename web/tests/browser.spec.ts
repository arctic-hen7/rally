import { test, expect } from '@playwright/test';

const email = process.env.RALLY_TEST_EMAIL || 'morgan@rally.test';
const password = process.env.RALLY_TEST_PASSWORD || 'rally-local-test-2026';
const title = 'Plan the release checklist';
let mission = '';
test.beforeAll(async ({ request }) => {
    let login = await request.post('/auth/login', { data: { email, password } });
    if (!login.ok() && process.env.RALLY_BOOTSTRAP_SECRET) {
        login = await request.post('/auth/bootstrap', {
            data: { email, password, name: 'Morgan Lee', code: process.env.RALLY_BOOTSTRAP_SECRET },
        });
    }
    expect(login.ok()).toBeTruthy();
    const topic = 'qa' + Date.now();
    expect(
        (
            await request.post('/api/topic.create', { data: { name: 'Release engineering', slug: topic } })
        ).ok(),
    ).toBeTruthy();
    const m = await request.post('/api/mission.create', {
        data: {
            title,
            topic,
            description: 'Coordinate the rollout and record the reasoning behind release decisions.',
        },
    });
    mission = (await m.json()).id;
    for (const body of [
        'Release candidates should carry a link to the verification run.',
        'The rollout checklist belongs in the repository so that changes can be reviewed alongside the implementation.',
    ]) {
        expect((await request.post('/api/post', { data: { thread: mission, body } })).ok()).toBeTruthy();
    }
});
test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await page.getByLabel('Email', { exact: true }).fill(email);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Missions', exact: true, level: 1 })).toBeVisible({
        timeout: 20000,
    });
});
test('desktop mission, messaging, search and thread controls', async ({ page }, info) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto('/missions/' + mission);
    await expect(page.getByRole('heading', { name: title })).toBeVisible();
    await page
        .getByRole('textbox', { name: 'Message', exact: true })
        .fill('Preserve a searchable handoff for the release captain.');
    await page.getByRole('button', { name: 'Send message', exact: true }).click();
    await expect(
        page.getByText('Preserve a searchable handoff for the release captain.', { exact: true }),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Mission details', exact: true }).click();
    await expect(page.getByText('Local workspace', { exact: true })).toBeVisible();
    await page.screenshot({ path: info.outputPath('mission-desktop.png') });
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await page.getByPlaceholder('Search decisions, messages, or missions…').fill('release captain');
    await expect(
        page
            .getByRole('dialog')
            .getByText('Preserve a searchable handoff for the release captain.', { exact: true })
            .first(),
    ).toBeVisible();
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Main', exact: true }).click();
    await page.getByRole('button', { name: 'New thread', exact: true }).click();
    await page.getByLabel('Thread title').fill('Release notes');
    await page.getByRole('button', { name: 'Create thread' }).click();
    await expect(page.locator('.thread-bar .tab.active')).toHaveAccessibleName('Release notes');
    expect(errors).toEqual([]);
});
test('addresses name what they show and earlier hash links still resolve', async ({ page }) => {
    await page.goto('/#mission/' + mission);
    await expect(page.getByRole('heading', { name: title })).toBeVisible();
    await expect(page).toHaveURL('/missions/' + mission);
    // There is one bot chat per agent, so give this one its own agent
    const agent = await page.request.post('/api/agent.create', {
        data: { name: 'addresses-' + Date.now(), model: 'gpt-6.2-sol' },
    });
    const bot = await page.request.post('/api/mission.create', {
        data: { kind: 'bot', title: 'Address book', agent: (await agent.json()).id },
    });
    expect(bot.ok()).toBeTruthy();
    // A bot chat reached through a generic or mistaken address settles on /bots/…
    const { id, thread } = await bot.json();
    await page.goto('/#thread/' + thread);
    await expect(page.getByRole('heading', { name: 'Address book' })).toBeVisible();
    await expect(page).toHaveURL('/bots/' + id);
    await page.goto('/missions/' + id);
    await expect(page).toHaveURL('/bots/' + id);
    await page.goto('/#Agents');
    await expect(page).toHaveURL('/agents');
    await page.goBack();
    await expect(page).toHaveURL('/bots/' + id);
    // Places are links, so they open in a new tab like any other
    await expect(page.locator('aside a[aria-current="page"]')).toHaveAttribute('href', '/bots/' + id);
    const [tab] = await Promise.all([
        page.context().waitForEvent('page'),
        page
            .getByRole('navigation')
            .getByRole('link', { name: 'Inbox' })
            .click({ modifiers: ['ControlOrMeta'] }),
    ]);
    await tab.waitForLoadState();
    expect(new URL(tab.url()).pathname).toBe('/inbox');
    await expect(page).toHaveURL('/bots/' + id);
});
test("the composer completes mentions, lets an approval settle and sets a joining agent's model", async ({
    page,
}) => {
    const created = await page.request.post('/api/mission.create', {
        data: { title: 'Completion ' + Date.now() },
    });
    const { id, thread } = await created.json();
    await page.goto('/missions/' + id);
    const message = page.getByRole('textbox', { name: 'Message', exact: true });
    await message.fill('Please ask @engi');
    await expect(page.getByRole('option', { name: /engineer/ })).toHaveAttribute('aria-selected', 'true');
    await message.press('Tab');
    await expect(message).toHaveValue('Please ask @engineer ');
    await expect(page.getByRole('listbox', { name: 'Suggestions' })).toHaveCount(0);
    const approval = page.getByText(/Give engineer access/);
    await page.getByRole('button', { name: 'Approve', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Approved' })).toBeVisible();
    await expect(approval).toHaveCount(0);
    // Further typing keeps the approval while the same agents are addressed
    await message.pressSequentially('to review');
    await expect(approval).toHaveCount(0);
    // The agent joining with this message can have its model chosen before it starts
    await page.getByRole('button', { name: 'Model picker' }).click();
    await expect(page.getByText('engineer joins with this model when you send your message.')).toBeVisible();
    const effort = page.getByRole('slider', { name: 'Reasoning effort' });
    await effort.fill('0');
    await expect(effort).toHaveAttribute('aria-valuetext', 'low');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Send message' }).click();
    await expect
        .poll(async () => {
            const shown = await page.request.post('/api/thread.show', { data: { thread } });
            return (await shown.json()).participants.find((p: any) => p.name === 'engineer')?.effort;
        })
        .toBe('low');
});
test('a repository takes its Git connection and checkout directory from its remote', async ({ page }) => {
    const forge = 'forge-' + Date.now();
    const host = 'https://' + forge + '.rally.test';
    const connection = await page.request.post('/api/connection.create', {
        data: { name: forge, host, username: 'alice', token: 'fixture-token' },
    });
    const { id } = await connection.json();
    await page.goto('/missions');
    await page.getByRole('button', { name: 'New mission', exact: true }).first().click();
    await page.getByRole('button', { name: 'Add repository' }).click();
    await page.getByLabel('Git remote').fill(host + '/team/scripts.git');
    await expect(page.getByLabel('Git connection')).toHaveValue(id);
    await expect(page.getByLabel('Checkout directory')).toHaveValue('scripts');
    // Anonymous access stays chosen once picked
    await page.getByLabel('Git connection').selectOption('anonymous');
    await expect(page.getByLabel('Git connection')).toHaveValue('anonymous');
    // A second checkout of the same name clashes until one is renamed, whether inferred or typed
    await page.getByRole('button', { name: 'Add repository' }).click();
    const second = page.getByLabel('Checkout directory').nth(1);
    await page.getByLabel('Git remote').nth(1).fill('https://elsewhere.rally.test/fork/scripts');
    await expect(second).toHaveValue('scripts');
    await expect(page.getByText('Another repository here already uses this directory.')).toHaveCount(2);
    await second.fill('tools');
    await expect(page.getByText('Another repository here already uses this directory.')).toHaveCount(0);
    await page.getByLabel('Checkout directory').first().fill('tools');
    await expect(page.getByText('Another repository here already uses this directory.')).toHaveCount(2);
    expect(await second.evaluate((e: HTMLInputElement) => e.validity.customError)).toBe(true);
    // A renamed directory no longer follows its remote
    await page.getByLabel('Git remote').nth(1).fill('https://elsewhere.rally.test/fork/other.git');
    await expect(second).toHaveValue('tools');
});
test('mobile navigation, mission shell and PWA manifest', async ({ page }, info) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/missions/' + mission);
    await expect(page.getByRole('heading', { name: title })).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath('mission-mobile.png') });
    await page.getByRole('button', { name: 'Open navigation' }).click();
    await page.getByRole('navigation').getByRole('link', { name: 'Agents', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Agents', exact: true })).toBeVisible();
    expect((await (await page.request.get('/manifest.webmanifest')).json()).display).toBe('standalone');
    await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('crossorigin', 'use-credentials');
});

test('thread menus fit the conversation on a phone and beside a details pane', async ({ page }) => {
    const thread = await page.request.post('/api/thread.create', {
        data: { mission, title: 'Release planning, verification, deployment and repository handover' },
    });
    expect(thread.ok()).toBeTruthy();
    await page.goto('/threads/' + (await thread.json()).id);
    const conversation = page.locator('.conversation');
    for (const width of [800, 320]) {
        await page.setViewportSize({ width, height: 640 });
        if (width === 800) await page.getByRole('button', { name: 'Mission details', exact: true }).click();
        const external = conversation.getByRole('button', { name: /External sessions/ });
        await external.click();
        const menu = conversation.locator('.popover');
        await expect(menu).toBeVisible();
        const bounds = (await conversation.boundingBox())!;
        const popup = (await menu.boundingBox())!;
        expect(popup.x).toBeGreaterThanOrEqual(bounds.x);
        expect(popup.x + popup.width).toBeLessThanOrEqual(bounds.x + bounds.width);
        await external.click();
        if (width === 800) await page.getByRole('button', { name: 'Close details' }).click();
    }
});

test('agent pane streams the run, accepts a queued answer and steers the same invocation', async ({
    page,
}, info) => {
    test.skip(process.env.RALLY_TEST_HARNESS !== '1', 'Requires the deterministic hosted test adapter');
    await page.goto('/missions/' + mission);
    const message = page.locator('.conversation').getByRole('textbox', { name: 'Message', exact: true });
    await message.fill('@engineer HOLD QUESTION');
    await page.getByRole('button', { name: 'Approve', exact: true }).click();
    await page.getByRole('button', { name: 'Send message', exact: true }).click();
    const pane = page.locator('.side-pane.working');
    await expect(pane).toBeVisible();
    await expect(pane.getByText('Which scope?', { exact: false }).first()).toBeVisible();
    await pane.getByRole('button', { name: 'Small', exact: true }).click();
    await pane.getByRole('button', { name: 'Send answer', exact: true }).click();
    await expect(pane.getByText('Answered', { exact: true })).toBeVisible();
    await message.fill('An ordinary message in an active 1:1');
    await expect(
        page.locator('.conversation').getByRole('button', { name: 'Send message', exact: true }),
    ).toBeEnabled();
    await expect(page.getByRole('button', { name: 'Send options', exact: true })).toBeVisible();
    await pane.getByRole('textbox', { name: 'Message' }).fill('FINISH this task');
    await pane.getByRole('button', { name: 'Send message', exact: true }).click();
    await expect(
        page.locator('.timeline').getByText('Completed after steering.', { exact: true }),
    ).toBeVisible();
    await page.screenshot({ path: info.outputPath('agent-pane.png') });
});

test('installed service worker displays a background agent notification', async ({ playwright, baseURL }) => {
    // Use a persistent profile and Chromium's notification backend on headless CI
    const context = await playwright.chromium.launchPersistentContext('', {
        channel: 'chromium',
        executablePath: process.env.CHROMIUM_PATH,
        args: ['--disable-features=NativeNotifications'],
        permissions: ['notifications'],
    });
    try {
        const origin = new URL(baseURL!).origin;
        const page = context.pages()[0];
        await page.goto(origin);
        const cdp = await context.newCDPSession(page);
        await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
        const registration = new Promise<string>((resolve) => {
            cdp.on('ServiceWorker.workerVersionUpdated', ({ versions }) => {
                const current = versions.find(
                    (v) => v.scriptURL === origin + '/sw.js' && v.status === 'activated',
                );
                if (current) resolve(current.registrationId);
            });
        });
        await cdp.send('ServiceWorker.enable');
        const registrationId = await registration;
        // Observe delivery even when a headless host immediately dismisses the notification
        const displayed: { tag: string; metadata: Record<string, string> }[] = [];
        cdp.on('BackgroundService.backgroundServiceEventReceived', ({ backgroundServiceEvent: event }) => {
            if (
                event.eventName === 'Notification displayed' &&
                event.serviceWorkerRegistrationId === registrationId
            ) {
                displayed.push({
                    tag: event.instanceId,
                    metadata: Object.fromEntries(event.eventMetadata.map(({ key, value }) => [key, value])),
                });
            }
        });
        await cdp.send('BackgroundService.startObserving', { service: 'notifications' });
        await cdp.send('BackgroundService.setRecording', { service: 'notifications', shouldRecord: true });
        await cdp.send('ServiceWorker.deliverPushMessage', {
            origin,
            registrationId,
            data: JSON.stringify({ title: 'Rally', body: 'Your agent has a question', thread: mission }),
        });
        await expect
            .poll(() => displayed)
            .toContainEqual({
                tag: mission,
                metadata: expect.objectContaining({ Title: 'Rally', Body: 'Your agent has a question' }),
            });
        // A main thread's address names only its mission, so the open tab is asked what it shows
        expect(
            (await page.request.post(origin + '/auth/login', { data: { email, password } })).ok(),
        ).toBeTruthy();
        const main = (
            await (await page.request.post(origin + '/api/thread.show', { data: { thread: mission } })).json()
        ).thread.id;
        await page.goto(origin + '/missions/' + mission);
        await expect(page.locator('.timeline')).toBeVisible();
        const push = (thread: string, body: string) =>
            cdp.send('ServiceWorker.deliverPushMessage', {
                origin,
                registrationId,
                data: JSON.stringify({ title: 'Rally', body, thread }),
            });
        await push(main, 'Already on screen');
        await push('th_elsewhere', 'Somewhere else');
        await expect.poll(() => displayed.map((d) => d.tag)).toContain('th_elsewhere');
        expect(displayed.map((d) => d.tag)).not.toContain(main);
    } finally {
        await context.close();
    }
});

test('skill authoring page supports browser back, Markdown preview and editing', async ({ page }, info) => {
    await page.getByRole('navigation').getByRole('link', { name: 'Skills' }).click();
    await page.getByRole('button', { name: 'New skill', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'New skill' })).toBeVisible();
    await page.goBack();
    await expect(page.getByRole('heading', { name: 'Skills', exact: true })).toBeVisible();
    await page.goForward();
    await page.getByLabel('Skill name').fill('decision-journal');
    await page.getByLabel('Description', { exact: true }).fill('Capture the reasons behind a decision.');
    await page
        .getByRole('textbox', { name: 'Instructions' })
        .fill('## Decisions\nRecord the alternatives considered.');
    await page.getByRole('button', { name: 'Preview', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Decisions' })).toBeVisible();
    await page.screenshot({ path: info.outputPath('skill-editor.png') });
    await page.getByRole('button', { name: 'Create skill', exact: true }).click();
    await page.getByRole('button', { name: /decision-journal/ }).click();
    await page.getByRole('button', { name: 'Edit skill', exact: true }).click();
    await expect(page.getByLabel('Description', { exact: true })).toHaveValue(
        'Capture the reasons behind a decision.',
    );
    await expect(page.getByRole('textbox', { name: 'Instructions' })).toContainText('alternatives');
});

test('sidebar thread navigation, status changes and full-height footer hover', async ({ page }) => {
    expect(
        (
            await page.request.post('/api/thread.create', { data: { mission, title: 'Sidebar test thread' } })
        ).ok(),
    ).toBeTruthy();
    expect(
        (
            await page.request.post('/api/capture', {
                data: {
                    mission,
                    title: 'Local review',
                    source: 'codex',
                    session: 'sidebar-session',
                    role: 'user',
                    key: 'initial',
                    body: 'Context from the local checkout.',
                },
            })
        ).ok(),
    ).toBeTruthy();
    const rename = await page.request.post('/api/thread.rename', {
        data: { thread: mission, title: 'Release planning' },
    });
    expect(rename.ok()).toBeTruthy();
    await page.goto('/missions/' + mission);
    await expect(page.getByRole('heading', { name: title })).toBeVisible();
    await expect(page.locator('.thread-bar .tab.active')).toHaveAccessibleName('Release planning');
    await expect(page.locator('.thread-bar .tab.active .default-star')).toBeVisible();
    await expect(page.locator('.thread-bar .tab.active')).toHaveAttribute(
        'aria-description',
        'Default thread',
    );
    const tree = page.locator('.mission-tree').filter({ has: page.locator('a[aria-current="page"]') });
    await tree.getByRole('button', { name: 'Show conversations in ' + title }).click();
    await tree.getByRole('link', { name: 'Sidebar test thread', exact: true }).click();
    await expect(page.locator('.thread-bar .tab.active')).toHaveText('Sidebar test thread');
    await tree.locator('summary').filter({ hasText: 'External sessions' }).click();
    await tree.getByRole('link', { name: 'Local review', exact: true }).click();
    await expect(page.locator('.timeline')).toContainText('Context from the local checkout.');
    await page.getByLabel('Mission status').selectOption('in-progress');
    await expect(page.getByLabel('Mission status')).toHaveValue('in-progress');
    const profile = page.locator('a.profile');
    await profile.hover();
    const bottom = await profile.evaluate((e) => ({
        row: e.getBoundingClientRect().bottom,
        sidebar: e.closest('aside')!.getBoundingClientRect().bottom,
    }));
    expect(Math.abs(bottom.row - bottom.sidebar)).toBeLessThan(1);
});

test('workspace settings save a status color and the new agent page supplies its model', async ({ page }) => {
    await page.getByRole('navigation').getByRole('link', { name: 'Agents' }).click();
    await page.getByRole('button', { name: 'New agent', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Model', exact: true })).toContainText('GPT-6.2-Sol');
    const effort = page.getByRole('slider', { name: 'Reasoning effort' });
    const levels = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
    await expect(effort).toHaveAttribute('aria-valuetext', 'medium');
    await page.getByLabel('Agent handle').fill('browser-reviewer');
    await expect(page.getByLabel('Agent instructions')).toHaveValue('');
    await effort.fill(String(levels.indexOf('max')));
    await page.getByRole('button', { name: 'Create agent' }).click();
    await page.locator('.resource-row').filter({ hasText: 'browser-reviewer' }).click();
    await page.getByRole('button', { name: 'Edit agent' }).click();
    await expect(effort).toHaveAttribute('aria-valuetext', 'max');
    await effort.fill(String(levels.indexOf('ultra')));
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.locator('.side-pane').getByText('ultra', { exact: true })).toBeVisible();
    await page.locator('a.profile').click();
    await page.getByRole('button', { name: 'New status' }).click();
    await page.getByLabel('Status name').fill('Ready to publish');
    await page.getByText('Rose', { exact: true }).click();
    await expect(page.getByRole('radio', { name: 'Rose' })).toBeChecked();
    await page.getByRole('button', { name: 'Create status' }).click();
    await expect(
        page.locator('.setting-line').filter({ hasText: 'Ready to publish' }).locator('.status-dot.rose'),
    ).toBeVisible();
});

test('webhook senders and the multi-trigger routine editor', async ({ page }, info) => {
    await page.getByRole('navigation').getByRole('link', { name: 'Routines' }).click();
    await page.getByRole('button', { name: 'New webhook', exact: true }).click();
    await page.getByLabel('Webhook name').fill('Pull request updates');
    await page.getByRole('button', { name: 'Create webhook', exact: true }).click();
    await page.getByRole('button', { name: 'Pull request updates', exact: true }).click();
    await page.getByRole('button', { name: 'Generate token' }).click();
    await page.getByLabel('Sender name').fill('Test service');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.locator('.editor-page code.secret')).toHaveText(/[0-9a-f]{64}/);
    await page.getByRole('button', { name: 'Back to Routines' }).click();
    await page.getByRole('button', { name: 'New routine', exact: true }).click();
    await page.getByLabel('Routine name').fill('Triage updates');
    await page.getByLabel('Shell command').fill('true');
    await page.getByRole('button', { name: 'Add repository' }).click();
    await page.getByLabel('Git remote').fill('https://rally.invalid/team/scripts.git');
    await page.getByLabel('Checkout directory').fill('scripts');
    await page.getByRole('button', { name: 'Schedule', exact: true }).click();
    await page.getByRole('combobox', { name: 'Repeat', exact: true }).selectOption('Weekdays');
    await page.getByLabel('Time zone').fill('Australia/Sydney');
    await page.getByRole('button', { name: 'Webhook', exact: true }).click();
    await page.getByLabel('Endpoint').selectOption({ label: 'Pull request updates' });
    await expect(page.locator('.editor-page .trigger-card small')).toContainText('MON-FRI');
    await page.screenshot({ path: info.outputPath('routine-triggers.png') });
    await page.getByRole('button', { name: 'Create routine', exact: true }).click();
    await page.getByRole('button', { name: /Triage updates/ }).click();
    await expect(page.locator('.pane-content')).toContainText('2 triggers');
});

test('private skills, credential overrides and organisation model settings', async ({ page }) => {
    await page.getByRole('navigation').getByRole('link', { name: 'Skills' }).click();
    await page.getByRole('button', { name: 'New skill', exact: true }).click();
    await page.getByLabel('Skill name').fill('design-library');
    await page.getByLabel('Description', { exact: true }).fill('Shared design work');
    await page.getByRole('textbox', { name: 'Instructions' }).fill('Read the team guidance.');
    await page.getByRole('button', { name: 'Create skill', exact: true }).click();
    await page.getByRole('button', { name: /design-library/ }).click();
    await page.getByRole('button', { name: 'Manage secrets' }).click();
    await page.getByRole('button', { name: 'Add secret' }).click();
    await page.getByLabel('Environment variable').fill('DESIGN_LIBRARY');
    await page.getByLabel('Secret value').fill('synthetic-test');
    await page.getByRole('button', { name: 'Save secret' }).click();
    await page.getByRole('button', { name: 'Make private', exact: true }).click();
    await expect(page.getByLabel('Make this skill private')).toBeChecked();
    await page.getByRole('button', { name: 'Attach to agent or mission' }).click();
    await page.getByLabel('Agent or mission').selectOption(mission);
    await page.getByRole('checkbox').check();
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.locator('.pane-content')).toContainText(mission);
    await page.goto('/missions/' + mission);
    await page.getByRole('button', { name: 'Mission details', exact: true }).click();
    await page.getByRole('button', { name: 'Manage secrets' }).click();
    await expect(page.locator('.secret-row').filter({ hasText: 'DESIGN_LIBRARY' })).toContainText(
        'design-library',
    );
    await page
        .locator('.secret-row')
        .filter({ hasText: 'DESIGN_LIBRARY' })
        .getByRole('button', { name: 'Override' })
        .click();
    await page.getByLabel('Secret value').fill('mission-test');
    await page.getByRole('button', { name: 'Save secret' }).click();
    await expect(page.locator('.secret-row').filter({ hasText: 'DESIGN_LIBRARY' })).toContainText(
        'Overrides design-library',
    );
    await page.locator('a.profile').click();
    await page.getByLabel('Small model').fill('test-summary');
    await page.getByRole('button', { name: 'Save settings' }).click();
    await expect(page.getByRole('status')).toContainText('Saved');
});

test('delegate a personal Git connection to a repository and withdraw it', async ({ page }, info) => {
    const origin = process.env.RALLY_TEST_GIT_ORIGIN;
    test.skip(!origin, 'Requires the disposable HTTPS forge');
    const name = 'Browser Git account';
    await page.goto('/settings');
    await page.getByRole('button', { name: 'New connection' }).click();
    await page.getByLabel('Connection name').fill(name);
    await page.getByLabel('Forge host or origin').fill(origin!);
    await page.getByLabel('Git username').fill('alice');
    await page.getByLabel('Access token').fill('alice-fixture');
    await page.getByRole('button', { name: 'Save connection' }).click();
    await expect(page.getByRole('button', { name: new RegExp(name) })).toBeVisible();
    await page.goto('/missions/' + mission);
    await page.getByRole('button', { name: 'Mission details', exact: true }).click();
    await page.getByRole('button', { name: 'Add repository' }).click();
    await page.getByLabel('Checkout directory').fill('browser');
    await page.getByLabel('Git remote').fill(origin + '/project.git');
    await page.getByLabel('Git connection').selectOption({ label: name + ' · alice' });
    await page.getByRole('checkbox', { name: /Allow current and future/ }).check();
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByText(/Contributed by Morgan Lee/)).toBeVisible();
    await page.getByRole('button', { name: 'Withdraw my access' }).click();
    await expect(page.getByText('Hosted Git access paused for')).toBeVisible();
    await page.screenshot({ path: info.outputPath('git-transfer.png') });
    await page.getByRole('button', { name: 'Take over', exact: true }).first().click();
    await page.getByLabel('Git connection').selectOption({ label: name + ' · alice' });
    await page.getByRole('checkbox', { name: /Allow current and future/ }).check();
    await page.getByRole('button', { name: 'Use my Git access' }).click();
    await expect(page.getByRole('button', { name: 'Withdraw my access' })).toBeVisible();
});

test('attach a directory within a folder, then withdraw and take it over', async ({ page }, info) => {
    test.skip(!process.env.RALLY_TEST_FOLDER, 'Requires a configured folder');
    await page.goto('/missions/' + mission);
    await page.getByRole('button', { name: 'Mission details', exact: true }).click();
    await page.getByRole('button', { name: 'Attach folder' }).click();
    await expect(page.getByRole('combobox', { name: /^Folder/ })).toHaveValue(/^fd_/);
    // Hidden directories and symbolic links stay out of the browser
    await expect(page.getByRole('button', { name: '.stversions' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'escape' })).toHaveCount(0);
    await page.getByRole('button', { name: 'projects', exact: true }).click();
    await page.getByRole('button', { name: 'rally', exact: true }).click();
    await expect(page.getByRole('navigation', { name: 'Directory' })).toContainText('rally');
    await expect(page.getByLabel('Name in the workspace')).toHaveAttribute('placeholder', 'rally');
    await page.getByLabel('Name in the workspace').fill('release-notes');
    await page.getByRole('checkbox', { name: 'Agents may change it' }).check();
    await page.getByRole('checkbox', { name: /read and change this directory/ }).check();
    await page.screenshot({ path: info.outputPath('folder-picker.png') });
    await page.getByRole('button', { name: /^Attach to/ }).click();
    await expect(page.getByText('notes/projects/rally · writable · Contributed by Morgan Lee')).toBeVisible();
    await expect(page.getByRole('button', { name: '1 folder' })).toBeVisible();
    await page.getByRole('button', { name: 'Withdraw my access' }).last().click();
    const paused = page.getByText('Folder access paused for');
    await expect(paused).toBeVisible();
    await paused.locator('..').getByRole('button', { name: 'Take over' }).click();
    await page.getByRole('checkbox', { name: /using my access to notes/ }).check();
    await page.getByRole('button', { name: 'Use my folder access' }).click();
    await expect(paused).toHaveCount(0);
    await page.goto('/settings');
    await page.getByRole('button', { name: 'Sharing' }).click();
    await expect(page.getByText(/release-notes · \/projects\/rally/)).toBeVisible();
});
test('private repository URL suggestions respect manual edits and requests can be attached read-only', async ({
    page,
}) => {
    test.skip(!process.env.RALLY_TEST_GIT_ORIGIN || !process.env.RALLY_TEST_HARNESS);
    const origin = process.env.RALLY_TEST_GIT_ORIGIN!;
    await page.goto('/settings');
    await page.getByRole('button', { name: 'Add URL', exact: true }).click();
    const source = page.getByLabel('Source Git URL');
    const destination = page.getByLabel('Hosted destination URL');
    const scope = page.getByRole('combobox', { name: 'Match', exact: true });
    await source.fill('git@git.route.test:team/component.git');
    await source.press('Tab');
    await expect(destination).toHaveValue('https://git.route.test/team/component.git');
    await expect(scope).toHaveValue('repository');
    await destination.fill('');
    await source.fill('git@git.route.test:team/');
    await source.press('Tab');
    await expect(destination).toHaveValue('');
    await expect(scope).toHaveValue('prefix');
    await destination.fill(origin);
    await source.fill('git@git.route.test:team');
    await source.press('Tab');
    await expect(destination).toHaveValue(origin);
    await page.getByRole('button', { name: 'Save rule' }).click();
    await expect(page.getByText('ssh://git@git.route.test/team', { exact: true })).toBeVisible();

    const agent = await page.request.post('/api/agent.create', {
        data: { name: 'route-ui-' + Date.now(), model: 'fixture' },
    });
    const posted = await page.request.post('/api/post', {
        data: {
            thread: mission,
            body: 'ROUTING_FIXTURE ' + JSON.stringify({ mode: 'missing', origin }),
            mentions: [(await agent.json()).id],
            confirm: true,
        },
    });
    expect(posted.ok()).toBeTruthy();
    await page.goto('/missions/' + mission);
    await expect(page.getByText('Git read access requested for', { exact: false })).toBeVisible();
    await page.getByLabel('About this repository request').click();
    await expect(
        page.getByText(
            'The URL of this repo matches an organisation routing rule, which may include public repos. Adding it will attach it read-only to this mission so Git can check it out using your credentials. Others in the mission will be able to implicitly read this repo, but not change it unless you add it fully to the mission as a workspace repo.',
        ),
    ).toBeVisible();
    await page.getByLabel('About this repository request').click();
    await page.getByRole('button', { name: 'Add to mission (read-only)' }).click();
    await page.getByLabel('Git connection').selectOption({ label: 'Forge · alice' });
    await page.getByRole('checkbox').check();
    await page.getByRole('button', { name: 'Add to mission (read-only)' }).click();
    await expect(page.getByRole('button', { name: 'Add to mission (read-only)' })).toHaveCount(0);
    const result = await page.request.post('/api/mission.show', { data: { mission } });
    expect((await result.json()).read_only_repos[0].remote).toBe(origin + '/dependency.git');
});

test('warns before saving an HTTP destination and selects credentials for its hosted origin', async ({
    page,
}) => {
    const internal = 'http://internal-forge:3000';
    await page.goto('/settings');
    await page.getByRole('button', { name: 'Add URL', exact: true }).click();
    const source = page.getByLabel('Source Git URL');
    const destination = page.getByLabel('Hosted destination URL');
    await source.fill('https://external.example/team/');
    await source.press('Tab');
    await destination.fill(internal + '/repos/');
    await source.fill('https://external.example/org/');
    await source.press('Tab');
    await expect(destination).toHaveValue(internal + '/repos/');
    await expect(page.getByRole('alert')).toContainText('Unencrypted Git destination');
    await expect(page.getByRole('alert')).toContainText(internal);
    await page.getByRole('button', { name: 'Save rule' }).click();
    await expect(page.getByText('Unencrypted HTTP', { exact: true }).first()).toBeVisible();

    await page.getByRole('button', { name: 'New connection' }).click();
    await page.getByLabel('Connection name').fill('Internal HTTP');
    await page.getByLabel('Forge host or origin').fill(internal);
    await expect(page.getByRole('alert')).toContainText('intercept');
    await page.getByLabel('Git username').fill('alice');
    await page.getByLabel('Access token').fill('fixture-token');
    await page.getByRole('button', { name: 'Save connection' }).click();
    await expect(page.getByRole('button', { name: /Internal HTTP/ })).toBeVisible();
    await page.goto('/missions/' + mission);
    await page.getByRole('button', { name: 'Mission details', exact: true }).click();
    await page.getByRole('button', { name: 'Add repository' }).click();
    await page.getByLabel('Git remote').fill('git@external.example:org/project.git');
    await page.getByLabel('Git connection').selectOption({ label: 'Internal HTTP · alice' });
    await expect(page.getByRole('alert')).toContainText(internal);
    await expect(page.getByRole('alert')).toContainText('credentials');
});

test.describe('Mobile workspace chat', () => {
    test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

    test('shows inline work, the model picker and a reasoned access decision', async ({ page }) => {
        test.skip(process.env.RALLY_TEST_HARNESS !== '1', 'Requires the hosted test adapter');
        const agents = await (await page.request.post('/api/agent.list', { data: {} })).json();
        const agent = agents.find((a: any) => a.name === 'engineer');
        const result = await page.request.post('/api/mission.create', {
            data: {
                title: 'Personal planning',
                kind: 'workspace',
                agent: agent.id,
            },
        });
        expect(result.ok()).toBeTruthy();
        const workspace = await result.json();
        await page.goto('/workspaces/' + workspace.id);
        await page.getByRole('button', { name: 'New chat', exact: true }).click();
        const message = page.getByRole('textbox', { name: 'Message', exact: true });
        const picker = page.getByRole('button', { name: 'Model picker' });
        await expect(picker).toBeHidden();
        await message.tap();
        await picker.tap();
        await page.getByRole('button', { name: 'Model', exact: true }).tap();
        await page.getByRole('button', { name: 'Custom model…' }).tap();
        await page.getByLabel('Custom model').fill('chat-model');
        await page.getByLabel('Custom model').press('Enter');
        // Custom models offer the full effort scale, none through ultra
        const effort = page.getByRole('slider', { name: 'Reasoning effort' });
        await effort.fill('4');
        await expect(effort).toHaveAttribute('aria-valuetext', 'high');
        await message.fill('ACCESS_FIXTURE ' + mission + ' HOLD');
        await message.press('Enter');
        await expect(page.getByRole('button', { name: 'Thinking', exact: true })).toBeVisible();
        await page.getByRole('button', { name: 'Review request' }).click();
        const modal = page.getByRole('dialog', { name: 'Agent access request' });
        await expect(modal).toContainText('Read the release decision for this chat');
        await modal.getByRole('button', { name: 'Allow this turn' }).click();
        await expect(page.locator('.timeline')).toContainText('granted reader');
        await message.fill('FINISH');
        await expect(page.getByRole('button', { name: 'Send options' })).toBeVisible();
        await message.press('Enter');
        await expect(page.getByRole('button', { name: /Thought for/ })).toBeVisible();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    });
});

test('an addressed agent is preselected and mixed busy and idle agents can be queued together', async ({
    page,
}) => {
    test.skip(process.env.RALLY_TEST_HARNESS !== '1', 'Requires the hosted test adapter');
    async function call(op: string, data: object) {
        const result = await page.request.post('/api/' + op, { data });
        expect(result.ok()).toBe(true);
        return result.json();
    }
    const agents = await call('agent.list', {});
    const engineer = agents.find((a: any) => a.name === 'engineer');
    const name = 'peer-' + Date.now();
    const peer = await call('agent.create', { name, model: 'peer-model' });
    const { thread } = await call('mission.create', {
        title: 'Multiple agents',
    });
    const active = await call('post', { thread, body: 'HOLD', mentions: [engineer.id], confirm: true });
    await call('post', { thread, body: 'Introduce peer', mentions: [peer.id], confirm: true });
    await expect
        .poll(async () => (await call('read', { thread })).runs.find((r: any) => r.agent === peer.id)?.status)
        .toBe('done');
    await page.goto('/threads/' + thread);
    const conversation = page.locator('.conversation');
    const message = conversation.getByRole('textbox', { name: 'Message', exact: true });
    const picker = conversation.getByRole('button', { name: 'Model picker' });
    await message.fill('@' + name + ' check');
    await picker.click();
    await expect(conversation.getByRole('button', { name: 'Model', exact: true })).toContainText(
        'peer-model',
    );
    await page.keyboard.press('Escape');
    await expect(conversation.getByRole('button', { name: 'Send options' })).toHaveCount(0);

    await message.fill('@engineer @' + name + ' check');
    await picker.click();
    await conversation.getByRole('button', { name, exact: true }).click();
    await conversation.getByRole('button', { name: 'Model', exact: true }).click();
    await conversation.getByRole('button', { name: 'Custom model…' }).click();
    await conversation.getByLabel('Custom model').fill('peer-next');
    await conversation.getByLabel('Custom model').press('Enter');
    const effort = conversation.getByRole('slider', { name: 'Reasoning effort' });
    await effort.fill('2');
    await expect(effort).toHaveAttribute('aria-valuetext', 'low');
    await page.keyboard.press('Escape');
    await conversation.getByRole('button', { name: 'Send options' }).click();
    await conversation.getByRole('button', { name: 'Queue for next turn' }).click();
    async function runs() {
        return (await call('read', { thread })).runs;
    }
    await expect
        .poll(async () => (await runs()).some((r: any) => r.agent === engineer.id && r.status === 'waiting'))
        .toBe(true);
    await expect
        .poll(
            async () => (await runs()).filter((r: any) => r.agent === peer.id && r.status === 'done').length,
        )
        .toBe(2);
    const latest = (await runs()).find((r: any) => r.agent === peer.id);
    expect(await call('run.show', { run: latest.id })).toMatchObject({ model: 'peer-next', effort: 'low' });
    await message.fill('@engineer FINISH');
    await message.press('Enter');
    await expect.poll(async () => (await call('run.show', { run: active.runs[0] })).status).toBe('done');
});
