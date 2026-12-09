(() => {
  const currencySelect = document.getElementById('boost-currency');
  const status = document.getElementById('boost-fx-status');
  const amounts = [...document.querySelectorAll('.boost-price-amount[data-inr]')];
  if (!currencySelect || !status || !amounts.length) return;

  const endpoint = 'https://open.er-api.com/v6/latest/INR';
  const maxAge = 24 * 60 * 60 * 1000;
  const rateCache = new Map();
  let requestId = 0;

  try {
    localStorage.removeItem('donut-boost-currency');
    localStorage.removeItem('donut-boost-selected-fx');
  } catch (_) {}

  function format(amount, currency) {
    try {
      return new Intl.NumberFormat(undefined, {
        style: 'currency', currency, maximumFractionDigits: currency === 'INR' ? 0 : 2
      }).format(amount);
    } catch (_) {
      return `${currency} ${amount.toFixed(2)}`;
    }
  }

  function applyRate(currency, rate, updatedAt) {
    amounts.forEach(element => {
      const inr = Number(element.dataset.inr);
      element.textContent = currency === 'INR' ? format(inr, currency) : format(inr * rate, currency);
    });
    if (currency === 'INR') {
      status.textContent = 'Prices are set in INR. Choose another currency for an estimate.';
      return;
    }
    const timestamp = updatedAt ? new Date(updatedAt).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '';
    status.textContent = `₹1 = ${format(rate, currency)} · Daily reference rate${timestamp ? ` · Updated ${timestamp}` : ''}`;
  }

  async function updatePrices({ persist = false } = {}) {
    const id = ++requestId;
    const currency = currencySelect.value;
    if (persist) {
      window.DonutAccount?.savePreferences?.({ boost_currency: currency });
    }
    if (currency === 'INR') {
      applyRate(currency, 1);
      return;
    }

    const saved = rateCache.get(currency);
    if (saved && Number.isFinite(saved.rate) && Date.now() - saved.savedAt < maxAge) {
      applyRate(currency, saved.rate, saved.updatedAt);
      return;
    }

    status.textContent = 'Updating daily reference rate…';
    try {
      const response = await fetch(endpoint, { cache: 'no-store' });
      if (!response.ok) throw new Error('Exchange rate request failed');
      const data = await response.json();
      const rate = Number(data?.rates?.[currency]);
      if (data?.result !== 'success' || data?.base_code !== 'INR' || !Number.isFinite(rate) || rate <= 0) {
        throw new Error('Selected currency rate is unavailable');
      }
      if (id !== requestId) return;
      const record = { currency, rate, updatedAt: data.time_last_update_utc, savedAt: Date.now() };
      rateCache.set(currency, record);
      applyRate(currency, rate, record.updatedAt);
    } catch (_) {
      if (id !== requestId) return;
      if (saved && Number.isFinite(saved.rate)) {
        applyRate(currency, saved.rate, saved.updatedAt);
        status.textContent += ' · Offline; using live session rate';
      } else {
        applyRate('INR', 1);
        status.textContent = 'Exchange rates are unavailable right now. Prices are shown in INR.';
      }
    }
  }

  function applyAccountCurrency(nextCurrency) {
    if (!nextCurrency || ![...currencySelect.options].some(option => option.value === nextCurrency)) return;
    if (currencySelect.value !== nextCurrency) {
      currencySelect.value = nextCurrency;
      updatePrices();
    }
  }

  window.addEventListener('donut-preferences-change', (event) => {
    const nextCurrency = event.detail?.boost_currency || window.DonutAccount?.getPreferences?.()?.boost_currency;
    if (nextCurrency) applyAccountCurrency(nextCurrency);
  });

  const initialAccountCurrency = window.DonutAccount?.getPreferences?.()?.boost_currency;
  if (initialAccountCurrency) applyAccountCurrency(initialAccountCurrency);

  currencySelect.addEventListener('change', () => updatePrices({ persist: true }));
  updatePrices();
})();
