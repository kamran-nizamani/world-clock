// ============================================
// Weather Dashboard Application
// ============================================

// OpenWeatherMap API Configuration
let weatherKey = '';
let latestWeatherRequest = 0;
let weatherRequestPending = false;

function setupWeatherAccess() {
    const form = document.createElement('form');
    const input = document.createElement('input');
    input.type = 'password';
    input.autocomplete = 'off';
    input.placeholder = 'OpenWeather API key (this page only)';
    input.setAttribute('aria-label', input.placeholder);
    input.required = true;
    const button = document.createElement('button');
    button.type = 'submit';
    button.textContent = 'Use key';
    form.append(input, button);
    searchInput.parentElement.before(form);
    form.addEventListener('submit', event => {
        event.preventDefault();
        const value = input.value.trim();
        if (!value) return;
        weatherKey = encodeURIComponent(value);
        input.value = '';
        button.textContent = 'Change key';
        searchCity(searchInput.value.trim() || 'London');
    });
}
const BASE_URL = 'https://api.openweathermap.org';

// ============================================
// State Management
// ============================================

let appState = {
    currentWeather: null,
    forecast: null,
    savedCities: JSON.parse(localStorage.getItem('savedCities')) || [],
    settings: JSON.parse(localStorage.getItem('weatherSettings')) || {
        tempUnit: 'celsius',
        windUnit: 'ms',
        autoRefresh: 'off'
    },
    lastUpdated: null,
    lastWeatherQuery: null,
    autoRefreshInterval: null
};

// ============================================
// DOM Elements
// ============================================

const searchInput = document.getElementById('searchInput');
const searchBtn = document.getElementById('searchBtn');
const searchResults = document.getElementById('searchResults');
const currentLocationBtn = document.getElementById('currentLocationBtn');
const settingsBtn = document.getElementById('settingsBtn');
const settingsModal = document.getElementById('settingsModal');
const closeSettingsBtn = document.getElementById('closeSettings');
const saveSettingsBtn = document.getElementById('savSettingsBtn');
const tempUnitSelect = document.getElementById('tempUnit');
const windUnitSelect = document.getElementById('windUnit');
const autoRefreshSelect = document.getElementById('autoRefresh');
const currentWeatherSection = document.getElementById('currentWeather');
const forecastSection = document.getElementById('forecastSection');
const forecastContainer = document.getElementById('forecastContainer');
const savedCitiesSection = document.getElementById('savedCitiesSection');
const savedCitiesContainer = document.getElementById('savedCitiesContainer');
const emptySavedCities = document.getElementById('emptySavedCities');
const errorMessage = document.getElementById('errorMessage');
const errorText = document.getElementById('errorText');
const closeErrorBtn = document.getElementById('closeError');
const loadingSpinner = document.getElementById('loadingSpinner');
const lastUpdatedSpan = document.getElementById('lastUpdated');

// ============================================
// Event Listeners
// ============================================

searchBtn.addEventListener('click', handleSearch);
searchInput.addEventListener('input', handleSearchInput);
searchInput.addEventListener('keypress', (e) => e.key === 'Enter' && handleSearch());
currentLocationBtn.addEventListener('click', handleCurrentLocation);
settingsBtn.addEventListener('click', openSettings);
closeSettingsBtn.addEventListener('click', closeSettings);
saveSettingsBtn.addEventListener('click', saveSettings);
closeErrorBtn.addEventListener('click', closeError);

// ============================================
// Initialize App
// ============================================

function init() {
    loadSettings();
    renderSavedCities();
    
    setupWeatherAccess();
    setupAutoRefresh();
}

// ============================================
// Search Functions
// ============================================

function handleSearchInput(e) {
    const query = e.target.value.trim();
    
    if (query.length < 2) {
        searchResults.classList.add('hidden');
        return;
    }

    // Simulate search suggestions (in production, use API)
    const suggestions = [
        'London', 'New York', 'Tokyo', 'Paris', 'Sydney',
        'Dubai', 'Singapore', 'Toronto', 'Berlin', 'Mumbai',
        'Los Angeles', 'Chicago', 'Amsterdam', 'Barcelona', 'Rome'
    ];

    const filtered = suggestions.filter(city =>
        city.toLowerCase().includes(query.toLowerCase())
    );

    if (filtered.length === 0) {
        searchResults.classList.add('hidden');
        return;
    }

    searchResults.innerHTML = filtered.map(city => `
        <div class="search-result-item" onclick="searchCity('${city}')">\n            <i class="fas fa-city"></i> ${city}
        </div>
    `).join('');

    searchResults.classList.remove('hidden');
}

function handleSearch() {
    const city = searchInput.value.trim();
    if (city) {
        searchCity(city);
    }
}

function searchCity(city) {
    searchInput.value = city;
    searchResults.classList.add('hidden');
    fetchWeather(city);
}

function handleCurrentLocation() {
    if (!weatherKey) return showError('Enter an OpenWeather API key first.');
    if (!navigator.geolocation) {
        return showError('Geolocation is not supported by your browser.');
    }

    // Reserve the request before waiting for permission or coordinates, so a
    // later search (including changing the session key) supersedes this one.
    const request = beginWeatherRequest();
    navigator.geolocation.getCurrentPosition(
        (position) => {
            if (!isLatestWeatherRequest(request)) return;
            const { latitude, longitude } = position.coords;
            fetchWeatherByCoords(latitude, longitude, request);
        },
        () => {
            if (!isLatestWeatherRequest(request)) return;
            finishWeatherRequest(request);
            showError('Unable to get your location. Please enable location access.');
        }
    );
}

// ============================================
// API Functions
// ============================================

function beginWeatherRequest() {
    if (!weatherKey) {
        showError('Enter an OpenWeather API key first.');
        return null;
    }

    const request = { id: ++latestWeatherRequest, key: weatherKey };
    weatherRequestPending = true;
    showLoading();
    return request;
}

function isLatestWeatherRequest(request) {
    return request.id === latestWeatherRequest;
}

function finishWeatherRequest(request) {
    if (!isLatestWeatherRequest(request)) return;
    weatherRequestPending = false;
    hideLoading();
}

async function fetchWeather(city) {
    const request = beginWeatherRequest();
    if (!request) return;
    return fetchWeatherPair(`q=${encodeURIComponent(city)}`, request, city);
}

async function fetchWeatherByCoords(lat, lon, request = beginWeatherRequest()) {
    if (!request || !isLatestWeatherRequest(request)) return;
    return fetchWeatherPair(`lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lon)}`, request);
}

async function fetchWeatherPair(query, request, city) {
    let errorMessage = 'Unable to fetch current weather. Check the city and API key.';
    try {
        const params = `${query}&appid=${request.key}&units=metric`;
        const weatherResponse = await fetch(`${BASE_URL}/data/2.5/weather?${params}`);
        if (!isLatestWeatherRequest(request)) return;
        if (!weatherResponse.ok) throw new Error('Current weather request failed');
        const weatherData = await weatherResponse.json();
        if (!isLatestWeatherRequest(request)) return;
        if (!weatherData?.main || !weatherData?.wind || !weatherData?.sys ||
            !weatherData?.weather?.[0]) {
            throw new Error('Invalid current weather response');
        }

        errorMessage = 'Unable to fetch the forecast. Please try again.';
        const forecastResponse = await fetch(`${BASE_URL}/data/2.5/forecast?${params}`);
        if (!isLatestWeatherRequest(request)) return;
        if (!forecastResponse.ok) throw new Error('Forecast request failed');
        const forecastData = await forecastResponse.json();
        if (!isLatestWeatherRequest(request)) return;
        if (!Array.isArray(forecastData?.list) ||
            forecastData.list.some(item => !item?.main || !item?.weather?.[0] ||
                !Number.isSafeInteger(item.dt) || !Number.isFinite(item.main.temp))) {
            throw new Error('Invalid forecast response');
        }

        // Commit only a complete pair belonging to the latest request.
        appState.currentWeather = weatherData;
        appState.forecast = forecastData;
        appState.lastUpdated = new Date();
        // Keep the successful query in memory only, never the provider key or
        // coordinate query in localStorage. Do not reverse-resolve a city name.
        appState.lastWeatherQuery = { query, city };
        saveCityToList(city ?? weatherData.name);
        renderCurrentWeather();
        renderForecast();
    } catch {
        // Do not display provider/network exception text, which may contain
        // request URLs or other details; old requests cannot change the UI.
        if (isLatestWeatherRequest(request)) showError(errorMessage);
    } finally {
        finishWeatherRequest(request);
    }
}

// ============================================
// Rendering Functions
// ============================================

// Treat weather and saved-city values as text, never markup or inline code.
function weatherElement(tag, className, value) {
    const element = document.createElement(tag);
    element.className = className;
    if (value !== undefined) element.textContent = String(value);
    return element;
}

function setWeatherIcon(image, icon, size) {
    // OpenWeather icon identifiers have two digits and a day/night suffix.
    if (typeof icon === 'string' && /^\d{2}[dn]$/.test(icon)) {
        image.src = `https://openweathermap.org/img/wn/${icon}@${size}x.png`;
    } else {
        image.removeAttribute('src');
    }
}

// The provider's timestamps are UTC seconds, not viewer-local clock times.
// Shift once, then format in UTC to preserve the supplied city offset.
function formatCityTimestamp(seconds, offset, options) {
    if (!Number.isSafeInteger(seconds)) return null;
    const hasOffset = Number.isInteger(offset) && Math.abs(offset) <= 86400;
    const shift = hasOffset ? offset : 0;
    const date = new Date((seconds + shift) * 1000);
    if (!Number.isFinite(date.getTime())) return null;
    const hours = String(Math.floor(Math.abs(shift) / 3600)).padStart(2, '0');
    const minutes = String(Math.floor(Math.abs(shift) % 3600 / 60)).padStart(2, '0');
    const remainingSeconds = Math.abs(shift) % 60;
    const suffix = remainingSeconds ? ':' + String(remainingSeconds).padStart(2, '0') : '';
    const zone = shift === 0 ? 'UTC' : `UTC${shift < 0 ? '-' : '+'}${hours}:${minutes}${suffix}`;
    return `${date.toLocaleString('en-US', { ...options, timeZone: 'UTC' })} (${zone})`;
}

function renderCurrentWeather() {
    const data = appState.currentWeather;
    const settings = appState.settings;

    // Convert temperature if needed
    let temp = data.main.temp;
    let feelsLike = data.main.feels_like;
    let tempUnit = '°C';

    if (settings.tempUnit === 'fahrenheit') {
        temp = (temp * 9/5) + 32;
        feelsLike = (feelsLike * 9/5) + 32;
        tempUnit = '°F';
    }

    // Convert wind speed if needed
    let windSpeed = data.wind.speed;
    let windUnit = 'm/s';

    if (settings.windUnit === 'kmh') {
        windSpeed = (windSpeed * 3.6).toFixed(1);
        windUnit = 'km/h';
    } else if (settings.windUnit === 'mph') {
        windSpeed = (windSpeed * 2.237).toFixed(1);
        windUnit = 'mph';
    }

    // Show when OpenWeather calculated these conditions, not when we render.
    const calculated = formatCityTimestamp(data.dt, data.timezone, {
        weekday: 'long', month: 'long', day: 'numeric',
        hour: '2-digit', minute: '2-digit', hour12: true
    });
    const dateString = calculated ? `Data calculated: ${calculated}` : 'Data calculation time unavailable';
    const timeOptions = { hour: '2-digit', minute: '2-digit', hour12: true };
    const sunrise = formatCityTimestamp(data.sys.sunrise, data.timezone, timeOptions) ?? 'Unavailable';
    const sunset = formatCityTimestamp(data.sys.sunset, data.timezone, timeOptions) ?? 'Unavailable';

    // Update DOM
    document.getElementById('cityName').textContent = `${data.name}, ${data.sys.country}`;
    document.getElementById('currentDate').textContent = dateString;
    document.getElementById('temperature').textContent = Math.round(temp);
    setWeatherIcon(document.getElementById('weatherIcon'), data.weather[0].icon, 4);
    document.getElementById('weatherDesc').textContent = data.weather[0].description;
    document.getElementById('feelsLike').textContent = `Feels like ${Math.round(feelsLike)}${tempUnit}`;
    document.getElementById('humidity').textContent = `${data.main.humidity}%`;
    document.getElementById('windSpeed').textContent = `${windSpeed} ${windUnit}`;
    document.getElementById('pressure').textContent = `${data.main.pressure} hPa`;
    document.getElementById('visibility').textContent = `${(data.visibility / 1000).toFixed(1)} km`;
    document.getElementById('sunrise').textContent = sunrise;
    document.getElementById('sunset').textContent = sunset;
    document.querySelector('.temp-unit').textContent = tempUnit;

    // Record receipt of the complete pair, not settings changes or redraws.
    lastUpdatedSpan.textContent = appState.lastUpdated?.toLocaleString('en-US', {
        month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
        second: '2-digit', hour12: true, timeZone: 'UTC'
    }) ?? '--';

    // Show current weather section
    currentWeatherSection.classList.remove('hidden');
}

function renderForecast() {
    const data = appState.forecast;
    const settings = appState.settings;
    let tempUnit = '°C';

    if (settings.tempUnit === 'fahrenheit') {
        tempUnit = '°F';
    }

    // OpenWeather supplies UTC timestamps and the city's offset in seconds.
    // Use the offset, then UTC formatting, rather than the viewer's timezone.
    const offset = data.city?.timezone;
    const hasOffset = Number.isInteger(offset) && Math.abs(offset) <= 86400;
    const timezone = hasOffset ? offset : 0;
    document.getElementById('forecastBasis').textContent =
        'Range of available 3-hour temperatures; partial days possible. ' +
        (hasOffset ? 'Dates use the city’s supplied UTC offset.' : 'City offset unavailable; dates use UTC.') +
        ' Icon and description show the first sample of each day.';

    const dailyForecasts = new Map();
    for (const item of data.list) {
        const day = Math.floor((item.dt + timezone) / 86400);
        const existing = dailyForecasts.get(day);
        const temp = item.main.temp;
        // temp_min/temp_max describe instantaneous spatial variation, not
        // daily highs and lows. Aggregate the actual forecast temperatures.
        if (existing) {
            existing.max = Math.max(existing.max, temp);
            existing.min = Math.min(existing.min, temp);
            if (item.dt < existing.first.dt) existing.first = item;
        } else {
            dailyForecasts.set(day, { min: temp, max: temp, first: item });
        }
    }

    // Render at most five dates in chronological order.
    const cards = [...dailyForecasts.entries()].sort((a, b) => a[0] - b[0])
        .slice(0, 5).map(([day, summary]) => {
        const date = new Date(day * 86400000).toLocaleDateString('en-US', {
            weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC'
        });
        const item = summary.first;
        let tempMax = summary.max;
        let tempMin = summary.min;

        if (settings.tempUnit === 'fahrenheit') {
            tempMax = Math.round((tempMax * 9/5) + 32);
            tempMin = Math.round((tempMin * 9/5) + 32);
        }

        const card = weatherElement('div', 'forecast-card');
        const icon = weatherElement('div', 'forecast-icon');
        const image = document.createElement('img');
        image.alt = 'Weather icon';
        setWeatherIcon(image, item.weather[0].icon, 2);
        icon.append(image);
        const temps = weatherElement('div', 'forecast-temps');
        temps.append(
            weatherElement('span', 'forecast-max', `${tempMax}${tempUnit}`),
            weatherElement('span', 'forecast-min', `${tempMin}${tempUnit}`)
        );
        card.append(
            weatherElement('div', 'forecast-day', date),
            icon,
            temps,
            weatherElement('div', 'forecast-desc', item.weather[0].description)
        );
        return card;
    });
    forecastContainer.replaceChildren(...cards);

    forecastSection.classList.remove('hidden');
}

function renderSavedCities() {
    const cities = appState.savedCities;
    emptySavedCities.style.display = cities.length === 0 ? 'block' : 'none';

    const cards = cities.map(city => {
        const card = weatherElement('div', 'city-card');
        card.addEventListener('click', () => searchCity(city.name));

        const remove = weatherElement('button', 'city-remove');
        remove.type = 'button';
        remove.setAttribute('aria-label', `Remove ${city.name}`);
        remove.append(weatherElement('i', 'fas fa-times'));
        remove.addEventListener('click', event => {
            event.stopPropagation();
            removeCity(city.name);
        });

        card.append(
            remove,
            weatherElement('div', 'city-name', city.name),
            weatherElement('div', 'city-temp', `${city.temp}°`),
            weatherElement('div', 'city-weather', city.weather)
        );
        return card;
    });
    savedCitiesContainer.replaceChildren(...cards);
}

function saveCityToList(cityName) {
    const data = appState.currentWeather;
    const settings = appState.settings;

    let temp = Math.round(data.main.temp);
    if (settings.tempUnit === 'fahrenheit') {
        temp = Math.round((temp * 9/5) + 32);
    }

    const cityData = {
        name: cityName,
        temp: temp,
        weather: data.weather[0].description
    };

    // Check if city already exists
    const existingIndex = appState.savedCities.findIndex(c => c.name === cityName);
    if (existingIndex !== -1) {
        appState.savedCities[existingIndex] = cityData;
    } else {
        appState.savedCities.unshift(cityData);
    }

    // Keep only last 10 cities
    if (appState.savedCities.length > 10) {
        appState.savedCities.pop();
    }

    localStorage.setItem('savedCities', JSON.stringify(appState.savedCities));
    renderSavedCities();
}

function removeCity(cityName) {
    appState.savedCities = appState.savedCities.filter(c => c.name !== cityName);
    localStorage.setItem('savedCities', JSON.stringify(appState.savedCities));
    renderSavedCities();
}

// ============================================
// Settings Functions
// ============================================

function loadSettings() {
    tempUnitSelect.value = appState.settings.tempUnit;
    windUnitSelect.value = appState.settings.windUnit;
    autoRefreshSelect.value = appState.settings.autoRefresh;
}

function openSettings() {
    settingsModal.classList.remove('hidden');
}

function closeSettings() {
    settingsModal.classList.add('hidden');
}

function saveSettings() {
    appState.settings.tempUnit = tempUnitSelect.value;
    appState.settings.windUnit = windUnitSelect.value;
    appState.settings.autoRefresh = autoRefreshSelect.value;

    localStorage.setItem('weatherSettings', JSON.stringify(appState.settings));

    // Re-render weather data with new units
    if (appState.currentWeather) {
        renderCurrentWeather();
        renderForecast();
    }

    // Setup auto-refresh
    setupAutoRefresh();

    closeSettings();
    showSuccess('Settings saved successfully!');
}

function setupAutoRefresh() {
    // Clear existing interval
    if (appState.autoRefreshInterval) {
        clearInterval(appState.autoRefreshInterval);
        appState.autoRefreshInterval = null;
    }

    const refreshMinutes = parseInt(appState.settings.autoRefresh);
    if (refreshMinutes > 0) {
        appState.autoRefreshInterval = setInterval(() => {
            // A background refresh must not supersede a pending user search.
            if (weatherKey && appState.lastWeatherQuery && !weatherRequestPending) {
                const { query, city } = appState.lastWeatherQuery;
                const request = beginWeatherRequest();
                fetchWeatherPair(query, request, city);
            }
        }, refreshMinutes * 60 * 1000);
    }
}

// ============================================
// UI Helper Functions
// ============================================

function showLoading() {
    loadingSpinner.classList.remove('hidden');
}

function hideLoading() {
    loadingSpinner.classList.add('hidden');
}

function showError(message) {
    errorText.textContent = message;
    errorMessage.classList.remove('hidden');
    setTimeout(closeError, 5000);
}

function closeError() {
    errorMessage.classList.add('hidden');
}

function showSuccess(message) {
    // Create temporary success message
    const successMsg = document.createElement('div');
    successMsg.className = 'success-message';
    successMsg.innerHTML = `<i class="fas fa-check-circle"></i> ${message}`;
    successMsg.style.cssText = `
        position: fixed;
        top: 2rem;
        right: 2rem;
        background: #2ecc71;
        color: white;
        padding: 1rem 1.5rem;
        border-radius: 8px;
        box-shadow: 0 10px 30px rgba(0, 0, 0, 0.3);
        display: flex;
        align-items: center;
        gap: 0.5rem;
        animation: slideInRight 0.4s ease;
        z-index: 999;
    `;
    document.body.appendChild(successMsg);
    setTimeout(() => successMsg.remove(), 3000);
}

// ============================================
// Initialize on Page Load
// ============================================

document.addEventListener('DOMContentLoaded', init);

// Cleanup on page unload
window.addEventListener('beforeunload', () => {
    if (appState.autoRefreshInterval) {
        clearInterval(appState.autoRefreshInterval);
    }
});
