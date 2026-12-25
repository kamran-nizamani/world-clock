const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

const script = readFileSync(join(__dirname, '../weather-dashboard/script.js'), 'utf8');

// Strict DOM test double: text data must never enter an HTML parser, and
// event handlers must be bound as functions rather than inline attributes.
class Element {
  constructor(tag = 'div') {
    this.tagName = tag;
    this.children = [];
    this.textContent = '';
    this.className = '';
    this.style = {};
    this.attributes = new Map();
    this.listeners = new Map();
    this.classList = { add() {}, remove() {} };
  }
  set innerHTML(_) { throw new Error('render must not parse data as HTML'); }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  setAttribute(name, value) {
    assert.ok(!name.startsWith('on'), 'inline event attributes are not allowed');
    this.attributes.set(name, String(value));
  }
  removeAttribute(name) { this.attributes.delete(name); delete this[name]; }
  addEventListener(name, listener) { this.listeners.set(name, listener); }
  click(event = {}) { return this.listeners.get('click')?.(event); }
  findClass(name) {
    if (this.className.split(' ').includes(name)) return this;
    for (const child of this.children) {
      const match = child.findClass(name);
      if (match) return match;
    }
  }
}
function harness() {
  const nodes = new Map();
  const get = id => {
    if (!nodes.has(id)) nodes.set(id, new Element());
    return nodes.get(id);
  };
  const context = vm.createContext({
    document: { getElementById: get, querySelector: get, createElement: tag => new Element(tag), addEventListener() {} },
    window: { addEventListener() {} },
    localStorage: { getItem: () => null, setItem() {} },
    setTimeout() {}, clearInterval() {}, setInterval() {},
    fetch() { throw new Error('network disabled'); },
  });
  vm.runInContext(script, context);
  return { get, context, run: source => vm.runInContext(source, context) };
}

test('saved city names and descriptions are displayed literally; clicks use exact city', () => {
  const h = harness();
  const name = "O'Brien <b>town</b>";
  const description = '<b>cloudy</b>';
  h.context.fixture = { name, temp: 21, weather: description };
  h.run(`
    appState.savedCities = [fixture];
    globalThis.selected = [];
    searchCity = name => selected.push(name);
    renderSavedCities();
  `);
  const container = h.get('savedCitiesContainer');
  const card = container.children[0];
  assert.equal(card.findClass('city-name').textContent, name);
  assert.equal(card.findClass('city-weather').textContent, description);
  assert.equal(card.findClass('city-temp').textContent, '21°');
  card.click();
  assert.deepEqual(Array.from(h.context.selected), [name]);

  let stopped = false;
  card.findClass('city-remove').click({ stopPropagation() { stopped = true; } });
  assert.ok(stopped);
  assert.equal(container.children.length, 0);
  assert.equal(h.get('emptySavedCities').style.display, 'block');
  assert.deepEqual(Array.from(h.context.selected), [name]);
});

test('forecast strings are literal text and unexpected icon codes produce no image URL', () => {
  const h = harness();
  const description = '<b>rain</b>';
  h.context.fixture = {
    list: [
      { dt: 1700000000, main: { temp: 11, temp_max: 12, temp_min: 10 }, weather: [{ icon: '01d', description }] },
      { dt: 1700200000, main: { temp: 14, temp_max: 16, temp_min: 9 }, weather: [{ icon: 'unexpected-code', description: 'clear' }] },
    ],
  };
  h.run('appState.forecast = fixture; renderForecast()');
  const cards = h.get('forecastContainer').children;
  assert.equal(cards.length, 2);
  assert.equal(cards[0].findClass('forecast-desc').textContent, description);
  assert.equal(cards[0].findClass('forecast-max').textContent, '11°C');
  assert.equal(cards[0].findClass('forecast-icon').children[0].src, 'https://openweathermap.org/img/wn/01d@2x.png');
  assert.equal(cards[1].findClass('forecast-icon').children[0].src, undefined);
  assert.equal(cards[1].findClass('forecast-desc').textContent, 'clear');
  h.run("appState.settings.tempUnit = 'fahrenheit'; renderForecast()");
  assert.equal(h.get('forecastContainer').children[0].findClass('forecast-max').textContent, '52°F');
});

test('current weather displays literal provider text and clears an invalid icon', () => {
  const h = harness();
  h.context.fixture = {
    name: '<b>city</b>', sys: { country: 'XX', sunrise: 1700000000, sunset: 1700040000 },
    main: { temp: 15, feels_like: 14, humidity: 50, pressure: 1010 },
    wind: { speed: 2 }, visibility: 10000,
    weather: [{ description: 'light <b>rain</b>', icon: '01n' }],
  };
  h.run('appState.currentWeather = fixture; renderCurrentWeather()');
  assert.equal(h.get('cityName').textContent, '<b>city</b>, XX');
  assert.equal(h.get('weatherDesc').textContent, 'light <b>rain</b>');
  assert.equal(h.get('weatherIcon').src, 'https://openweathermap.org/img/wn/01n@4x.png');
  h.run("appState.currentWeather.weather[0].icon = 'not-an-icon'; renderCurrentWeather()");
  assert.equal(h.get('weatherIcon').src, undefined);
});

test('forecast ranges use every available temperature in the city-local calendar day', () => {
  const h = harness();
  const sample = (utc, temp) => ({
    dt: Date.parse(utc) / 1000,
    // Optional instantaneous spatial extrema are not daily extrema.
    main: { temp, temp_min: -50, temp_max: 50 },
    weather: [{ icon: '01d', description: 'clear' }],
  });
  h.context.fixture = {
    city: { timezone: 5 * 3600 },
    list: [
      sample('2026-12-25T15:00:00Z', 12),
      sample('2026-12-25T18:00:00Z', 8),
      sample('2026-12-25T21:00:00Z', 4),
      sample('2026-12-26T00:00:00Z', 9),
      sample('2026-12-26T03:00:00Z', 21),
    ],
  };
  h.run('appState.forecast = fixture; renderForecast()');
  const cards = h.get('forecastContainer').children;
  assert.equal(cards.length, 2);
  const range = card => [card.findClass('forecast-day').textContent,
    card.findClass('forecast-min').textContent, card.findClass('forecast-max').textContent];
  assert.deepEqual(cards.map(range), [['Fri, Dec 25', '8°C', '12°C'], ['Sat, Dec 26', '4°C', '21°C']]);
  h.run("appState.settings.tempUnit = 'fahrenheit'; renderForecast()");
  assert.deepEqual(h.get('forecastContainer').children.map(range),
    [['Fri, Dec 25', '46°F', '54°F'], ['Sat, Dec 26', '39°F', '70°F']]);
});

test('negative city offset, unsorted samples, and missing optional extrema', () => {
  const h = harness();
  const sample = (utc, temp, description) => ({
    dt: Date.parse(utc) / 1000, main: { temp },
    weather: [{ icon: '01d', description }],
  });
  h.context.fixture = {
    city: { timezone: -3.5 * 3600 },
    list: [
      sample('2026-12-26T06:00:00Z', 20, 'later'),
      sample('2026-12-26T00:00:00Z', 6, 'previous day'),
      sample('2026-12-26T03:00:00Z', 3, 'earlier'),
      sample('2026-12-26T09:00:00Z', 10, 'later still'),
    ],
  };
  h.run('appState.forecast = fixture; renderForecast()');
  const cards = h.get('forecastContainer').children;
  const range = card => [card.findClass('forecast-day').textContent,
    card.findClass('forecast-min').textContent, card.findClass('forecast-max').textContent,
    card.findClass('forecast-desc').textContent];
  assert.deepEqual(cards.map(range),
    [['Fri, Dec 25', '3°C', '6°C', 'previous day'], ['Sat, Dec 26', '10°C', '20°C', 'later']]);
  assert.match(h.get('forecastBasis').textContent, /city’s supplied UTC offset/);
  h.run('delete appState.forecast.city.timezone; renderForecast()');
  assert.deepEqual(h.get('forecastContainer').children.map(range),
    [['Sat, Dec 26', '3°C', '20°C', 'previous day']]);
  assert.match(h.get('forecastBasis').textContent, /dates use UTC/);
});

test('current data calculation and solar times use the selected city offset', () => {
  const h = harness();
  const seconds = value => Date.parse(value) / 1000;
  h.context.fixture = {
    name: 'Karachi', timezone: 18000, dt: seconds('2026-12-25T21:00:00Z'),
    sys: { country: 'PK', sunrise: seconds('2026-12-26T02:10:00Z'), sunset: seconds('2026-12-26T12:45:00Z') },
    main: { temp: 15, feels_like: 14, humidity: 50, pressure: 1010 },
    wind: { speed: 2 }, visibility: 10000, weather: [{ description: 'clear', icon: '01d' }],
  };
  h.run('appState.currentWeather = fixture; renderCurrentWeather()');
  assert.match(h.get('currentDate').textContent, /Data calculated: Saturday, December 26.*02:00 AM.*UTC\+05:00/);
  assert.equal(h.get('sunrise').textContent, '07:10 AM (UTC+05:00)');
  assert.equal(h.get('sunset').textContent, '05:45 PM (UTC+05:00)');
  h.run('appState.currentWeather.timezone = -12600; renderCurrentWeather()');
  assert.match(h.get('currentDate').textContent, /Friday, December 25.*05:30 PM.*UTC-03:30/);
  assert.equal(h.get('sunrise').textContent, '10:40 PM (UTC-03:30)');
});

test('missing or invalid current timestamps are unavailable; invalid offsets use UTC', () => {
  const h = harness();
  h.context.fixture = {
    name: 'City', timezone: '18000', dt: Date.parse('2026-12-26T02:10:00Z') / 1000,
    sys: { country: 'XX', sunrise: null, sunset: '1700040000' },
    main: { temp: 15, feels_like: 14, humidity: 50, pressure: 1010 },
    wind: { speed: 2 }, visibility: 10000, weather: [{ description: 'clear', icon: '01d' }],
  };
  h.run('appState.currentWeather = fixture; renderCurrentWeather()');
  assert.match(h.get('currentDate').textContent, /02:10 AM.*\(UTC\)/);
  assert.equal(h.get('sunrise').textContent, 'Unavailable');
  assert.equal(h.get('sunset').textContent, 'Unavailable');
  h.run('delete appState.currentWeather.dt; appState.currentWeather.sys.sunset = Number.MAX_SAFE_INTEGER; renderCurrentWeather()');
  assert.equal(h.get('currentDate').textContent, 'Data calculation time unavailable');
  assert.equal(h.get('sunset').textContent, 'Unavailable');
});

test('unit rerender keeps the recorded successful fetch time', () => {
  const h = harness();
  h.context.fixture = {
    name: 'City', timezone: 0, sys: { country: 'XX' },
    main: { temp: 15, feels_like: 14, humidity: 50, pressure: 1010 },
    wind: { speed: 2 }, visibility: 10000, weather: [{ description: 'clear', icon: '01d' }],
  };
  h.run('appState.currentWeather = fixture; appState.lastUpdated = new Date("2026-12-25T21:03:04Z"); renderCurrentWeather()');
  assert.match(h.get('lastUpdated').textContent, /Dec 25.*09:03:04 PM/);
  const received = h.get('lastUpdated').textContent;
  h.run("appState.settings.tempUnit = 'fahrenheit'; renderCurrentWeather()");
  assert.equal(h.get('lastUpdated').textContent, received);
  assert.equal(h.get('temperature').textContent, 59);
});
