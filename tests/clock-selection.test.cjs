const assert = require('node:assert/strict');
const { test } = require('node:test');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const script = fs.readFileSync(path.join(__dirname, '../script.js'), 'utf8');
const defaults = ['America/New_York', 'Europe/London', 'Asia/Tokyo'];

function load(raw = null, { readError = false, writeError = false, clipboard, instant = '2026-01-15T12:00:00Z' } = {}) {
    let now = new Date(instant).valueOf();
    class FixedDate extends Date {
        constructor(...args) { super(...(args.length ? args : [now])); }
    }
    const elements = new Map();
    const writes = [];
    const timeouts = [];
    let init;
    function element() {
        const handlers = new Map();
        const classes = new Set();
        return {
            value: '', innerHTML: '', style: {}, dataset: {}, disabled: false,
            classList: {
                add(name) { classes.add(name); }, remove(name) { classes.delete(name); },
                contains(name) { return classes.has(name); }
            },
            addEventListener(event, fn) { handlers.set(event, fn); },
            click() { if (!this.disabled) handlers.get('click')?.({target: this}); },
            input(value) { this.value = value; handlers.get('input')?.({target: this}); },
            appendChild() {}, focus() {},
            querySelectorAll() { return []; }
        };
    }
    const document = {
        getElementById(id) {
            if (!elements.has(id)) elements.set(id, element());
            return elements.get(id);
        },
        createElement: element,
        querySelector(selector) {
            if (!/^(?:\.offset-display|\.digital-clock|\.date-display)/.test(selector)) return null;
            if (!elements.has(selector)) elements.set(selector, element());
            return elements.get(selector);
        },
        addEventListener(event, handler) {
            if (event === 'DOMContentLoaded') init = handler;
        }
    };
    const context = vm.createContext({
        document, Date: FixedDate, navigator: { clipboard }, window: { addEventListener() {} },
        localStorage: {
            getItem() {
                if (readError) throw new Error('Storage denied');
                return raw;
            },
            setItem(key, value) {
                if (writeError) throw new Error('Quota exceeded');
                writes.push([key, value]);
            }
        },
        setInterval() { return 1; }, clearInterval() {}, setTimeout(callback) { timeouts.push(callback); return 2; }, clearTimeout() {}, console,
    });
    vm.runInContext(script, context);
    init();
    return {
        copy: async () => {
            const btn = element();
            btn.dataset.timezone = 'Asia/Tokyo';
            btn.textContent = 'Copy Time';
            context.copyTestButton = btn;
            await vm.runInContext('copyTimeToClipboard({target: copyTestButton, currentTarget: copyTestButton})', context);
            return btn;
        },
        finishFeedback: () => timeouts.splice(0).forEach(callback => callback()),
        setNow: timestamp => { now = new Date(timestamp).valueOf(); },
        offset: timezone => document.querySelector(`.offset-display[data-timezone="${timezone}"]`).textContent,
        selected: () => JSON.parse(vm.runInContext('JSON.stringify(selectedTimezones)', context)),
        run: source => vm.runInContext(source, context),
        grid: document.getElementById('clocksGrid'), status: document.getElementById('storageStatus'), element: id => document.getElementById(id), writes
    };
}

test('corrupt or unavailable stored data does not stop the clocks', () => {
    for (const raw of ['broken{', '{}', '42', '"Europe/London"']) {
        const app = load(raw);
        assert.deepEqual(app.selected(), defaults);
        assert.match(app.grid.innerHTML, /New York/);
        assert.equal(app.writes.length, 0);
        assert.match(app.status.textContent, /could not be loaded/);
    }
    const app = load(null, { readError: true });
    assert.deepEqual(app.selected(), defaults);
});

test('stored selections are unique known timezones; valid empty stays empty', () => {
    const app = load(JSON.stringify(['Asia/Tokyo', 'No/Such_Zone', 'Asia/Tokyo', 17, 'Europe/London']));
    assert.deepEqual(app.selected(), ['Asia/Tokyo', 'Europe/London']);
    assert.match(app.grid.innerHTML, /Tokyo/);
    assert.equal(app.writes.length, 0);
    assert.deepEqual(load('[]').selected(), []);
    assert.deepEqual(load('["No/Such_Zone"]').selected(), defaults);
});

test('subsequent reset restores immutable defaults after modal toggles', () => {
    const app = load();
    app.run('toggleTimezone("Asia/Tokyo", {style: {}})');
    assert.deepEqual(app.selected(), defaults.slice(0, 2));
    app.run('resetToDefault()');
    assert.deepEqual(app.selected(), defaults);
    app.run('toggleTimezone("Asia/Dubai", {style: {}})');
    app.run('resetToDefault()');
    assert.deepEqual(app.selected(), defaults);
    assert.equal(app.writes.at(-1)[1], JSON.stringify(defaults));
});

test('storage write failure still updates the current tab', () => {
    const app = load('["Asia/Tokyo"]', { writeError: true });
    app.run('toggleTimezone("Asia/Dubai", {style: {}})');
    assert.deepEqual(app.selected(), ['Asia/Tokyo', 'Asia/Dubai']);
    assert.match(app.grid.innerHTML, /Dubai/);
    assert.match(app.status.textContent, /this tab only/);
});

test('Add opens the timezone browser without requiring a search', () => {
    const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
    const markup = html.match(/<button[^>]*id="addBtn"[^>]*>/)[0];
    const app = load();
    const add = app.element('addBtn');
    const modal = app.element('modal');
    const search = app.element('searchInput');
    for (const value of ['', 'not-a-real-timezone', 'Tokyo', '']) {
        search.input(value);
        modal.classList.add('hidden');
        assert.equal(add.disabled, false, "Add should stay enabled for " + value);
        add.click();
        assert.equal(modal.classList.contains('hidden'), false);
    }
    assert.doesNotMatch(markup, /\bdisabled\b/);
});

test('clock shows the actual seasonal and fractional UTC offsets', () => {
    const app = load(JSON.stringify(['America/New_York', 'Europe/London', 'Asia/Kolkata']));
    assert.match(app.grid.innerHTML, /UTC-5</);
    assert.match(app.grid.innerHTML, /UTC\+5:30</);
    assert.equal(app.offset('America/New_York'), 'UTC-5');
    assert.equal(app.offset('Europe/London'), 'UTC+0');
    assert.equal(app.offset('Asia/Kolkata'), 'UTC+5:30');
    app.setNow('2026-07-15T12:00:00Z');
    app.run('updateClocks()');
    assert.equal(app.offset('America/New_York'), 'UTC-4');
    assert.equal(app.offset('Europe/London'), 'UTC+1');
    assert.equal(app.offset('Asia/Kolkata'), 'UTC+5:30');
});

test('clipboard unavailable or denied never claims success; approved copy writes the time', async () => {
    const unavailable = load('["Asia/Tokyo"]');
    const blockedButton = await unavailable.copy();
    assert.equal(blockedButton.textContent, 'Copy unavailable');
    assert.equal(blockedButton.classList.contains('copied'), false);

    const denied = load('["Asia/Tokyo"]', {clipboard: {writeText: async () => {
        throw new Error('Permission denied');
    }}});
    const deniedButton = await denied.copy();
    assert.equal(deniedButton.textContent, 'Copy failed');
    assert.equal(deniedButton.classList.contains('copied'), false);

    const writes = [];
    const allowed = load('["Asia/Tokyo"]', {clipboard: {writeText: async text => writes.push(text)}});
    const copiedButton = await allowed.copy();
    assert.deepEqual(writes, ['21:00:00 - Jan 15, 2026']);
    assert.equal(copiedButton.textContent, '✓ Copied!');
    assert.equal(copiedButton.classList.contains('copied'), true);
    assert.equal(copiedButton.disabled, true);
    allowed.finishFeedback();
    assert.equal(copiedButton.textContent, 'Copy Time');
    assert.equal(copiedButton.disabled, false);
    assert.equal(copiedButton.classList.contains('copied'), false);
});
