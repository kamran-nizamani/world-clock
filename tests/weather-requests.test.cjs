const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

const script = readFileSync(join(__dirname, '../weather-dashboard/script.js'), 'utf8');
const response = (data, ok = true) => ({ ok, status: ok ? 200 : 401, json: async () => data });
const weather = name => ({
  name, sys: { country: 'XX' }, main: { temp: 15 }, wind: { speed: 1 },
  weather: [{ description: 'clear', icon: '01d' }],
});
const forecast = name => ({ city: { name }, list: [] });

function harness() {
  const listeners = {};
  const requests = [];
  const nodes = new Map();
  const node = id => {
    if (!nodes.has(id)) nodes.set(id, {
      value: '', textContent: '', classList: { add() {}, remove() {} },
      addEventListener() {},
    });
    return nodes.get(id);
  };
  const context = vm.createContext({
    document: { getElementById: node, addEventListener() {} },
    window: { addEventListener() {} },
    localStorage: { getItem: () => null, setItem() {} },
    navigator: { geolocation: { getCurrentPosition(ok, fail) { listeners.location = { ok, fail }; } } },
    setTimeout() {}, clearInterval() {}, setInterval(callback) { listeners.refresh = callback; return 1; },
    fetch(url) { return new Promise((resolve, reject) => requests.push({ url, resolve, reject })); },
  });
  vm.runInContext(script, context);
  vm.runInContext(`
    globalThis.effects = [];
    showLoading = () => effects.push('loading');
    hideLoading = () => effects.push('hidden');
    showError = message => effects.push('error:' + message);
    saveCityToList = name => effects.push('saved:' + name);
    renderCurrentWeather = () => effects.push('current:' + appState.currentWeather.name);
    renderForecast = () => effects.push('forecast:' + appState.forecast.city.name);
  `, context);
  const run = source => vm.runInContext(source, context);
  return { context, requests, listeners, run, effects: () => Array.from(context.effects) };
}
const tick = () => new Promise(resolve => setImmediate(resolve));

test('without a session key, search and location never call providers', async () => {
  const h = harness();
  await h.run("fetchWeather('London')");
  h.run('handleCurrentLocation()');
  assert.equal(h.requests.length, 0);
  assert.equal(h.listeners.location, undefined);
  assert.equal(h.effects().filter(effect => effect.startsWith('error:')).length, 2);
});

test('a slower old forecast cannot overwrite a newer city or mix keys', async () => {
  const h = harness();
  const old = h.run("weatherKey = 'old-test-key'; fetchWeather('Old')");
  h.requests[0].resolve(response(weather('Old')));
  await tick();
  assert.match(h.requests[1].url, /appid=old-test-key/);
  const newer = h.run("weatherKey = 'new-test-key'; fetchWeather('New')");
  assert.match(h.requests[2].url, /appid=new-test-key/);
  h.requests[2].resolve(response(weather('New')));
  await tick();
  assert.match(h.requests[3].url, /appid=new-test-key/);
  h.requests[3].resolve(response(forecast('New')));
  await newer;
  const before = h.effects();
  const received = h.run('appState.lastUpdated');
  assert.ok(Number.isFinite(received.getTime()));
  h.requests[1].resolve(response(forecast('Old')));
  await old;
  assert.deepEqual(h.effects(), before);
  assert.equal(h.run('appState.lastUpdated'), received);
  assert.equal(h.run('appState.currentWeather.name'), 'New');
  assert.equal(h.run('appState.forecast.city.name'), 'New');
  assert.ok(before.includes('current:New'));
  assert.ok(before.includes('forecast:New'));
});

test('a key change while current conditions are pending skips the old forecast', async () => {
  const h = harness();
  const old = h.run("weatherKey = 'old-test-key'; fetchWeather('Old')");
  const newer = h.run("weatherKey = 'new-test-key'; fetchWeather('New')");
  h.requests[0].resolve(response(weather('Old')));
  await tick();
  // Resolve any improperly started old forecast so the regression can finish.
  const stale = h.requests.slice(2);
  stale.forEach(req => req.resolve(response(forecast('Old'))));
  await old;
  assert.equal(stale.length, 0);
  assert.ok(!h.effects().includes('hidden'));
  h.requests[1].resolve(response(weather('New')));
  await tick();
  h.requests[2].resolve(response(forecast('New')));
  await newer;
});

test('failed forecast keeps the last complete weather pair', async () => {
  const h = harness();
  h.run("appState.currentWeather = {name:'Previous'}; appState.forecast = {city:{name:'Previous'}}; appState.lastUpdated = new Date(12345)");
  const p = h.run("weatherKey='test-key'; fetchWeather('New')");
  h.requests[0].resolve(response(weather('New')));
  await tick();
  h.requests[1].resolve(response({ message: 'denied' }, false));
  await p;
  assert.equal(h.run('appState.currentWeather.name'), 'Previous');
  assert.equal(h.run('appState.forecast.city.name'), 'Previous');
  assert.equal(h.run('appState.lastUpdated.getTime()'), 12345);
  assert.ok(h.effects().some(effect => effect.startsWith('error:')));
  assert.ok(!h.effects().some(effect => effect.startsWith('saved:')));
});

test('a late geolocation callback cannot replace an explicit city search', async () => {
  const h = harness();
  h.run("weatherKey='test-key'; handleCurrentLocation()");
  const p = h.run("fetchWeather('New')");
  h.listeners.location.ok({ coords: { latitude: 1, longitude: 2 } });
  await tick();
  assert.equal(h.requests.length, 1);
  h.requests[0].resolve(response(weather('New')));
  await tick();
  h.requests[1].resolve(response(forecast('New')));
  await p;
  assert.equal(h.run('appState.currentWeather.name'), 'New');
});

test('a superseded network failure does not hide the current loading state', async () => {
  const h = harness();
  const old = h.run("weatherKey='old-test-key'; fetchWeather('Old')");
  const newer = h.run("weatherKey='new-test-key'; fetchWeather('New')");
  h.requests[0].reject(new Error('network exception with old-test-key'));
  await old;
  assert.deepEqual(h.effects(), ['loading', 'loading']);
  h.requests[1].reject(new Error('network exception with new-test-key'));
  await newer;
  assert.ok(h.effects().some(effect => effect.startsWith('error:')));
  assert.ok(h.effects().includes('hidden'));
  assert.ok(h.effects().every(effect => !effect.includes('test-key')));
});

test('successful coordinates fetch a matching current and forecast pair', async () => {
  const h = harness();
  const p = h.run("weatherKey='test-key'; fetchWeatherByCoords(1.25, -2.5)");
  assert.match(h.requests[0].url, /lat=1.25&lon=-2.5&appid=test-key/);
  h.requests[0].resolve(response(weather('Coordinates')));
  await tick();
  assert.match(h.requests[1].url, /lat=1.25&lon=-2.5&appid=test-key/);
  h.requests[1].resolve(response(forecast('Coordinates')));
  await p;
  assert.equal(h.run('appState.currentWeather.name'), 'Coordinates');
  assert.equal(h.run('appState.forecast.city.name'), 'Coordinates');
  assert.ok(h.effects().includes('saved:Coordinates'));
  assert.equal(h.effects().at(-1), 'hidden');
});

test('auto-refresh does not interrupt a pending explicit search', async () => {
  const h = harness();
  h.run("weatherKey='test-key'; appState.currentWeather={name:'Old'}; appState.settings.autoRefresh='5'; setupAutoRefresh()");
  const p = h.run("fetchWeather('New')");
  h.listeners.refresh();
  assert.equal(h.requests.length, 1);
  h.requests[0].resolve(response(weather('New')));
  await tick();
  h.requests[1].resolve(response(forecast('New')));
  await p;
  h.listeners.refresh();
  assert.equal(h.requests.length, 3);
  assert.match(h.requests[2].url, /q=New&/);
});

test('invalid forecast sample does not replace the previous complete pair', async () => {
  for (const sample of [
    { dt: '1700000000', main: { temp: 12 }, weather: [{ icon: '01d' }] },
    { dt: 1700000000, main: { temp: null }, weather: [{ icon: '01d' }] },
    { dt: 1700000000, main: {}, weather: [{ icon: '01d' }] },
  ]) {
    const h = harness();
    h.run("appState.currentWeather = {name:'Previous'}; appState.forecast = {city:{name:'Previous'}}");
    const p = h.run("weatherKey='test-key'; fetchWeather('New')");
    h.requests[0].resolve(response(weather('New')));
    await tick();
    h.requests[1].resolve(response({ city: { name: 'New' }, list: [sample] }));
    await p;
    assert.equal(h.run('appState.currentWeather.name'), 'Previous');
    assert.equal(h.run('appState.forecast.city.name'), 'Previous');
    assert.ok(h.effects().some(effect => effect.startsWith('error:')));
    assert.ok(!h.effects().some(effect => effect.startsWith('saved:')));
  }
});

test('auto-refresh preserves the exact confirmed city search, including country', async () => {
  const h = harness();
  h.run("weatherKey='test-key'; appState.settings.autoRefresh='5'; setupAutoRefresh()");
  const p = h.run("fetchWeather('Springfield,US')");
  h.requests[0].resolve(response(weather('Springfield')));
  await tick();
  h.requests[1].resolve(response(forecast('Springfield')));
  await p;
  h.listeners.refresh();
  assert.match(h.requests[2].url, /q=Springfield%2CUS&/);
  h.requests[2].resolve(response(weather('Springfield')));
  await tick();
  assert.match(h.requests[3].url, /q=Springfield%2CUS&/);
  h.requests[3].resolve(response(forecast('Springfield')));
  await tick();
  assert.ok(h.effects().includes('saved:Springfield,US'));
});

test('auto-refresh preserves selected coordinates after a failed new city search', async () => {
  const h = harness();
  h.run("weatherKey='test-key'; appState.settings.autoRefresh='5'; setupAutoRefresh()");
  const first = h.run('fetchWeatherByCoords(1.25, -2.5)');
  h.requests[0].resolve(response(weather('Coordinates')));
  await tick();
  h.requests[1].resolve(response(forecast('Coordinates')));
  await first;
  const failed = h.run("fetchWeather('Unresolved')");
  h.requests[2].resolve(response(weather('Unresolved'), false));
  await failed;
  h.listeners.refresh();
  assert.match(h.requests[3].url, /lat=1.25&lon=-2.5&/);
  h.requests[3].resolve(response(weather('Coordinates')));
  await tick();
  assert.match(h.requests[4].url, /lat=1.25&lon=-2.5&/);
  h.requests[4].resolve(response(forecast('Coordinates')));
  await tick();
});

test('initialization restores the saved auto-refresh setting without fetching prematurely', () => {
  const h = harness();
  h.run("setupWeatherAccess=()=>{}; renderSavedCities=()=>{}; appState.settings.autoRefresh='5'; init()");
  assert.equal(typeof h.listeners.refresh, 'function');
  h.listeners.refresh();
  assert.equal(h.requests.length, 0);
});
