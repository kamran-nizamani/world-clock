const assert = require('node:assert/strict');
const { test } = require('node:test');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const script = fs.readFileSync(path.join(__dirname, '../script.js'), 'utf8');
const defaults = ['America/New_York', 'Europe/London', 'Asia/Tokyo'];

function load(raw = null, { readError = false, writeError = false } = {}) {
    const elements = new Map();
    const writes = [];
    let init;
    function element() {
        return {
            value: '', innerHTML: '', style: {}, dataset: {},
            classList: { add() {}, remove() {} },
            addEventListener() {}, appendChild() {}, focus() {},
            querySelectorAll() { return []; }
        };
    }
    const document = {
        getElementById(id) {
            if (!elements.has(id)) elements.set(id, element());
            return elements.get(id);
        },
        createElement: element,
        querySelector() { return null; },
        addEventListener(event, handler) {
            if (event === 'DOMContentLoaded') init = handler;
        }
    };
    const context = vm.createContext({
        document, window: { addEventListener() {} },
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
        setInterval() { return 1; }, clearInterval() {}, console,
    });
    vm.runInContext(script, context);
    init();
    return {
        selected: () => JSON.parse(vm.runInContext('JSON.stringify(selectedTimezones)', context)),
        run: source => vm.runInContext(source, context),
        grid: document.getElementById('clocksGrid'), status: document.getElementById('storageStatus'), writes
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
