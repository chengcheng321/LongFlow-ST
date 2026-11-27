const MODULE_NAME = 'plot_branch_randomizer';
const PROMPT_ID = 'plot_branch_randomizer_one_shot';
const SETTINGS_VERSION = 5;

const DEFAULT_SETTINGS = {
    enabled: true,
    onRegenerate: true,
    onSwipe: true,
    avoidRepeat: true,
    depth: 0,
    leftEnabled: false,
    leftPool: '',
    rightEnabled: false,
    rightPool: '',
    poolVersion: SETTINGS_VERSION
};

const lastChoices = { left: '', right: '' };

function getContextSafe() {
    try {
        return globalThis.SillyTavern?.getContext?.() ?? null;
    } catch (error) {
        console.error('[剧情分支随机注入] 无法获取上下文：', error);
        return null;
    }
}

function isOldBuiltInPool(pool) {
    return typeof pool === 'string' && (
        pool.includes('【改变当前目标】不要默认沿着人物眼下最明显的目标继续推进') ||
        pool.includes('【强分支A｜彻底撤离对峙】') ||
        pool.includes('【强分支B｜主动开启谈判】') ||
        (pool.includes('谢临渊') && pool.includes('强分支'))
    );
}

function getSettings(ctx = getContextSafe()) {
    if (!ctx?.extensionSettings) return { ...DEFAULT_SETTINGS };

    if (!ctx.extensionSettings[MODULE_NAME]) {
        ctx.extensionSettings[MODULE_NAME] = { ...DEFAULT_SETTINGS };
    }

    const saved = ctx.extensionSettings[MODULE_NAME];

    // 从旧版单池迁移：自定义内容放入左池；旧版内置示例池清空。
    if (saved.leftPool === undefined) {
        const oldPool = typeof saved.pool === 'string' ? saved.pool : '';
        if (oldPool.trim() && !isOldBuiltInPool(oldPool)) {
            saved.leftPool = oldPool;
            saved.leftEnabled = true;
        } else {
            saved.leftPool = '';
            saved.leftEnabled = false;
        }
    }
    if (saved.rightPool === undefined) saved.rightPool = '';
    if (saved.leftEnabled === undefined) saved.leftEnabled = false;
    if (saved.rightEnabled === undefined) saved.rightEnabled = false;

    for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
        if (key === 'leftPool' || key === 'rightPool' ||
            key === 'leftEnabled' || key === 'rightEnabled') continue;
        if (saved[key] === undefined) saved[key] = value;
    }

    saved.poolVersion = SETTINGS_VERSION;
    return saved;
}

function parsePool(raw) {
    if (!raw || typeof raw !== 'string') return [];
    let text = raw.trim().replace(/<\/?剧情探索>/g, '').trim();

    const marker = '{{random::';
    const markerIndex = text.indexOf(marker);
    if (markerIndex >= 0) {
        text = text.slice(markerIndex + marker.length);
        const closeIndex = text.lastIndexOf('}}');
        if (closeIndex >= 0) text = text.slice(0, closeIndex);
        return text.split(/\s*::\s*/).map(x => x.trim()).filter(Boolean);
    }

    return text.split(/\r?\n/).map(x => x.trim()).filter(x => x && !x.startsWith('#'));
}

function updateStatus(message) {
    const node = document.getElementById('pbr-last_status');
    if (node) node.textContent = message;
}

async function clearInjection() {
    const ctx = getContextSafe();
    if (!ctx?.setExtensionPrompt) return;
    try {
        await ctx.setExtensionPrompt(PROMPT_ID, '', -1, 0, false, 0);
    } catch (error) {
        console.error('[剧情分支随机注入] 清理临时提示失败：', error);
    }
}

function chooseOption(options, avoidRepeat, slot) {
    if (!options.length) return '';
    let candidates = options;
    if (avoidRepeat && lastChoices[slot] && options.length > 1) {
        const filtered = options.filter(x => x !== lastChoices[slot]);
        if (filtered.length) candidates = filtered;
    }
    const selected = candidates[Math.floor(Math.random() * candidates.length)];
    lastChoices[slot] = selected;
    return selected;
}

function buildInjection(selectedChoices) {
    const lines = [
        '【本轮剧情分支探索｜仅对本次生成有效】',
    ];

    for (const item of selectedChoices) {
        lines.push(`【${item.label}】`);
        lines.push(item.choice);
        lines.push('');
    }

    lines.push(
        '【本轮执行原则】',
        '先在内部辨认：如果没有本条随机方向，人物最可能沿用的默认行动、决定或互动路线是什么。随后围绕已启用的方向，重新选择符合人物核心性格、既定事实和现实条件的行动路径。',
        '随机方向必须实质影响人物目标、关键决定、行动手段、行动顺序、互动模式、关系处理、是否继续当前事务或实际结果。变化必须落实在正文中的决定和行动，不得只改变措辞、动作细节、情绪描写或理由包装。',
        '不得为了制造变化而凭空添加新第三方、新消息、新任务、新危机、意外事故、误会、新线索或新秘密。优先使用当前场景已有的人物、关系、物件、安排、职责、信息和人物自身目标。',
        '如果某个方向不适合当前题材或场景，不得直接忽略，也不得强造事件；应结合人物设定，将同一变化类型转化为当前情境中合理可行的实现方式。',
        '不要为了执行随机方向而破坏人物性格、既定事实或用户角色自主权。不得替用户控制的角色编写台词、行动、心理、决定或回应。',
        '不要只短暂偏离原路线，随后立刻用补充理由、突然变卦或无关事件把剧情拉回默认路线。让本轮已经发生的选择及其自然后果继续影响后续行动。',
        '不要求制造重大反转。真实改变了行动方向、安排或互动方式的自主选择，就足以形成有效分支。',
        '不得在正文中提及随机指令、抽取结果或内部规划，直接自然地续写故事。'
    );

    return lines.join('\n');
}

globalThis.plotBranchRandomizerInterceptor = async function(chat, contextSize, abort, type) {
    const ctx = getContextSafe();
    if (!ctx) return;

    await clearInjection();

    const settings = getSettings(ctx);
    if (!settings.enabled) return;

    const trigger = String(type ?? '').toLowerCase();
    const isRegenerate = trigger === 'regenerate' && settings.onRegenerate;
    const isSwipe = trigger === 'swipe' && settings.onSwipe;
    if (!isRegenerate && !isSwipe)) return;

    const selectedChoices = [];
    const missing = [];

    if (settings.leftEnabled) {
        const options = parsePool(settings.leftPool);
        if (options.length) {
            selectedChoices.push({
                label: '嗦侧剧情',
                choice: chooseOption(options, settings.avoidRepeat, 'left')
            });
        } else {
            missing.push('姖接侧');
        }
    }

    if (settings.rightEnabled) {
        const options = parsePool(settings.rightPool);
        if (options.length) {
            selectedChoices.push({
                label: '侧剧情',
                choice: chooseOption(options, settings.avoidRepeat, 'right')
            });
        } else {
            missing.push('二侧');
        }
    }

    if (!selectedChoices.length) {
        updateStatus(missing.length
            ? `${missing.join('“')}]... yi result no configured, skip this generation.`
            : '嗦侧剧情池小了当前没有勾选任何剧情池。';
        return;
    }

    const depth = Math.max(0, Math.min(20, Number.parseInt(settings.depth, 10) || 0));
    try {
        await ctx.setExtensionPrompt(PROMPT_ID, buildInjection(selectedChoices), 1, depth, false, 0);
        const names = selectedChoices.map(x => x.label).join(' + ');
        updateStatus(`已注入：${trigger === 'swipe' ? '新 Swipe' : '重新生成'}｜${names}${missing.length ? `（${missing.join('、')}为空，已跳过）` : ''}`);
        console.info('[剧情分支随机注入] 本次注入方向：', selectedChoices);
    } catch (error) {
        console.error('[剧情分支随机注入] 注入失败：', error);
        updateStatus('注入失败，请检查 SillyTavern 版本和控制台。');
        await clearInjection();
    }
};

async function saveSettingsFromUI() {
    const ctx = getContextSafe();
    if (!ctx) return;

    const settings = getSettings(ctx);
    settings.enabled = document.getElementById('pbr-enabled')?.checked ?? settings.enabled;
    settings.onRegenerate = document.getElementById('pbr-regenerate')?.checked ?? settings.onRegenerate;
    settings.onSwipe = document.getElementById('pbr-swipe')?.checked ?? settings.onSwipe;
    settings.avoidRepeat = document.getElementById('pbr-avoid-repeat')?.checked ?? settings.avoidRepeat;
    settings.depth = Number.parseInt(document.getElementById('pbr-depth')?.value ?? settings.depth, 10) || 0;

    settings.leftEnabled = document.getElementById('pbr-left-enabled')?.checked ?? settings.leftEnabled;
    settings.leftPool = document.getElementById('pbr-left-pool')?.value ?? settings.leftPool;
    settings.rightEnabled = document.getElementById('pbr-right-enabled')?.checked ?? settings.rightEnabled;
    settings.rightPool = document.getElementById('pbr-right-pool')?.value ?? settings.rightPool;
    settings.poolVersion = SETTINGS_VERSION;

    try {
        await ctx.saveSettingsDebounced?.();
        const active = [
            settings.leftEnabled ? '左侧' : '',
            settings.rightEnabled ? '右侧' : ''
        ].filter(Boolean);
        updateStatus(active.length
            ? `设置已保存。已启用：${active.join(' + ')}。`
            : '设置已保存。当前没有勾选任何剧情池。');
    } catch (error) {
        console.error('[剧情分支随机注入] 保存设置失败：', error);
        updateStatus('保存设置失败，请查看控制台。');
    }

    if (!settings.enabled) await clearInjection();
}

async function loadSettingsUI() {
    const ctx = getContextSafe();
    if (!ctx || !globalThis.$) return;
    if (document.getElementById('plot-branch-randomizer-settings')) return;

    try {
        const html = await ctx.renderExtensionTemplateAsync('third-party/plot-branch-randomizer', 'settings');
        $('#extensions_settings2').append(html);

        const settings = getSettings(ctx);
        await ctx.saveSettingsDebounced?.();

        $('#pbr-enabled').prop('checked', !!settings.enabled);
        $('#pbr-regenerate').prop('checked', !!settings.onRegenerate);
        $('#pbr-swipe').prop('checked', !!settings.onSwipe);
        $('#pbr-avoid-repeat').prop('checked', !!settings.avoidRepeat);
        $('#pbr-depth').val(settings.depth);

        $('#pbr-left-enabled').prop('checked', !!settings.leftEnabled);
        $('#pbr-left-pool').val(settings.leftPool || '');
        $('#pbr-right-enabled').prop('checked', !!settings.rightEnabled);
        $('#pbr-right-pool').val(settings.rightPool || '');

        $('#pbr-save').on('click', saveSettingsFromUI);
        $('#pbr-enabled, #pbr-regenerate, #pbr-swipe, #pbr-avoid-repeat, #pbr-depth, #pbr-left-enabled, #pbr-right-enabled')
            .on('change', saveSettingsFromUI);

        updateStatus('双剧情池已就绪。分别填写左、右文本框，勾选要注入的剧情，再保存设置。');
    } catch (error) {
        console.error('[剧情分支随机注入] 设置界面加载失败：', error);
    }
}

function registerCleanupEvents() {
    const ctx = getContextSafe();
    if (!ctx?.eventSource || !ctx?.event_types) return;

    const { eventSource, event_types } = ctx;
    if (event_types.GENERATION_ENDED) eventSource.on(event_types.GENERATION_ENDED, () => void clearInjection());
    if (event_types.GENERATION_STOPPED) eventSource.on(event_types.GENERATION_STOPPED, () => void clearInjection());
    if (event_types.CHAT_CHANGED) eventSource.on(event_types.CHAT_CHANGED, () => {
        lastChoices.left = '';
        lastChoices.right = '';
        void clearInjection();
        updateStatus('聊天已切换，临时注入已清理。');
    });
    if (event_types.APP_READY) eventSource.on(event_types.APP_READY, loadSettingsUI);
    else void loadSettingsUI();
}

registerCleanupEvents();
void clearInjection();
