/* SaaS Spend Track - trial gate (client side).
   Entitlement is decided server-side by /api/me; this only renders the UI.
   Fails OPEN: if the backend can't be reached, the app is left usable so a
   bad deploy never bricks it. */
(function () {
  'use strict';

  var SUPPORT_URL = 'mailto:hello@saasspendtrack.com?subject=Annual%20plan%20availability';

  function el(html) {
    var d = document.createElement('div');
    d.innerHTML = html.trim();
    return d.firstChild;
  }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
  }); }

  function removeGate() {
    var g = document.getElementById('sst-gate'); if (g) g.remove();
  }

  var providerNames = { google: 'Google', microsoft: 'Microsoft' };
  var oauthMessages = {
    oauth_unlinked: 'This provider is not connected. Sign in by email, then connect it in Settings.',
    oauth_linked: 'Sign-in method connected.',
    oauth_conflict: 'That provider account could not be connected. Choose a different provider account and try again.',
    oauth_error: 'Provider sign-in did not complete. You can try again or sign in by email.',
  };

  async function getOAuthJson(route) {
    var response = await fetch('/api/auth/oauth/' + route, {
      credentials: 'same-origin', cache: 'no-store', redirect: 'error',
    });
    if (!response.ok) throw new Error('oauth_status_unavailable');
    return response.json();
  }

  async function showProviderButtons(gate, login) {
    try {
      if (!login) return;
      var result = await getOAuthJson('providers');
      var options = gate.querySelector('.sst-oauth-options');
      Object.keys(providerNames).forEach(function (provider) {
        if (!result.providers.includes(provider)) return;
        var link = document.createElement('a');
        link.className = 'sst-btn sst-btn--ghost';
        link.href = '/api/auth/oauth/' + provider + '/start';
        link.textContent = 'Continue with ' + providerNames[provider];
        options.appendChild(link);
      });
      if (options.children.length) {
        options.hidden = false;
        gate.querySelector('.sst-auth-divider').hidden = false;
      }
    } catch (_) {
      // Email sign-in remains available if provider discovery fails.
    }
  }

  async function showOAuthSettings(message) {
    var section = document.getElementById('sst-oauth-settings');
    if (!section) return;
    var status = document.getElementById('sst-oauth-status');
    var list = document.getElementById('sst-oauth-connections');
    status.textContent = message || '';
    if (message) section.hidden = false;
    list.replaceChildren();
    try {
      var result = await getOAuthJson('connections');
      result.connections.forEach(function (item) {
        if (!Object.hasOwn(providerNames, item.provider)) return;
        var label = providerNames[item.provider];
        if (item.connected) {
          var connected = document.createElement('p');
          connected.textContent = label + ' — Connected';
          list.appendChild(connected);
          return;
        }
        var form = document.createElement('form');
        form.method = 'post';
        form.action = '/api/auth/oauth/' + item.provider + '/start';
        var button = document.createElement('button');
        button.type = 'submit';
        button.className = 'sst-btn sst-btn--ghost';
        button.textContent = 'Connect ' + label;
        form.appendChild(button);
        list.appendChild(form);
      });
      section.hidden = !message && !list.children.length;
    } catch (_) {
      status.textContent = 'Connection status is unavailable. Reopen Settings to try again.';
      section.hidden = false;
    }
  }

  // ---- login screen ----
  function showLogin(message, mode) {
    var login = mode === 'login';
    removeGate();
    var gate = el('<div class="sst-gate" id="sst-gate" role="dialog" aria-modal="true" aria-labelledby="sst-login-title"><div class="sst-gate__card">' +
      '<div class="sst-gate__logo">SaaS Spend Track</div>' +
      '<h2 id="sst-login-title">' + (login ? 'Welcome back' : 'Start your free trial') + '</h2>' +
      '<p>' + (login ? 'Choose how to sign in to your workspace.' : '7 days of full access. No credit card required.') + '</p>' +
      (message ? '<div class="sst-gate__msg sst-gate__msg--err" role="alert">' + esc(message) + '</div>' : '') +
      '<div class="sst-oauth-options" aria-label="Sign-in providers" hidden></div>' +
      '<p class="sst-auth-divider" hidden>Or sign in with email</p>' +
      '<div id="sst-login-body">' +
      '<input type="email" id="sst-email" placeholder="you@company.com" autocomplete="email" aria-label="Work email" />' +
      '<button class="sst-btn" id="sst-send">Email me a sign-in link</button>' +
      '</div>' +
      '<div class="sst-gate__foot">' + (login ? 'New here? ' : 'Already have an account? ') + '<button type="button" class="sst-btn sst-btn--ghost" id="sst-switch">' + (login ? 'Start free trial' : 'Log in') + '</button></div>' +
      '</div></div>');
    document.body.appendChild(gate);
    void showProviderButtons(gate, login);

    gate.querySelector('#sst-switch').addEventListener('click', function () { showLogin(null, login ? 'trial' : 'login'); });
    var btn = gate.querySelector('#sst-send');
    var input = gate.querySelector('#sst-email');
    setTimeout(function () { try { input.focus(); } catch (_) {} }, 0);
    input.addEventListener('keydown', function (e) { if (e.key === 'Enter') btn.click(); });
    btn.addEventListener('click', function () {
      var email = (input.value || '').trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { input.focus(); return; }
      btn.disabled = true; btn.textContent = 'Sending…';
      fetch('/api/auth/request', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: email }),
      }).then(function (response) {
        return response.json().then(function (result) {
          if (!response.ok || result.ok !== true || result.emailed !== true) throw new Error('email_failed');
        });
      }).then(function () {
        gate.querySelector('#sst-login-body').innerHTML =
          '<div class="sst-gate__msg sst-gate__msg--ok" role="status">Check your inbox at <b>' + esc(email) +
          '</b> for your sign-in link. It expires in 15 minutes.</div>';
      }).catch(function () {
        btn.disabled = false; btn.textContent = 'Send failed — try again';
      });
    });
  }

  function bindSignOut(button, error) {
    button.addEventListener('click', async function (event) {
      event.preventDefault();
      if (button.getAttribute('aria-disabled') === 'true') return;
      button.setAttribute('aria-disabled', 'true');
      error.textContent = '';
      try {
        var response = await fetch('/api/auth/logout', {
          method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
        });
        if (!response.ok || (await response.json()).ok !== true) throw new Error('logout_failed');
      } catch (_) {
        error.textContent = 'Could not sign out. Try again.';
        button.removeAttribute('aria-disabled');
        return;
      }

      try {
        var theme = localStorage.getItem('saasspendtrack.theme');
        localStorage.clear();
        if (theme === 'light' || theme === 'dark') localStorage.setItem('saasspendtrack.theme', theme);
      } catch (_) {}
      try { sessionStorage.clear(); } catch (_) {}
      location.replace('/?mode=login');
    });
  }

  function showAccountMenu(me) {
    var menu = document.getElementById('sst-account-menu');
    if (!menu) return;
    var trigger = menu.querySelector('summary');
    trigger.textContent = (me.email || '?').slice(0, 2).toUpperCase();
    menu.querySelector('#sst-account-email').textContent = me.email || '';
    menu.querySelector('#sst-account-entitlement').hidden = me.platformOwner !== true;
    bindSignOut(menu.querySelector('#sst-account-signout'), menu.querySelector('[role="alert"]'));
    document.addEventListener('click', function (event) {
      if (!menu.contains(event.target)) menu.open = false;
    });
    menu.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && menu.open) {
        menu.open = false;
        trigger.focus();
      }
    });
    menu.hidden = false;
  }

  // ---- expiry / paywall ----
  function showPaywall() {
    removeGate();
    var gate = el('<div class="sst-gate" id="sst-gate" role="dialog" aria-modal="true" aria-labelledby="sst-paywall-title"><div class="sst-gate__card">' +
      '<div class="sst-gate__logo">SaaS Spend Track</div>' +
      '<h2 id="sst-paywall-title">Your trial has ended</h2>' +
      '<p>Your access is paused but your data is safe. Paid checkout is temporarily unavailable. Contact us for plan availability.</p>' +
      '<a class="sst-btn" href="' + SUPPORT_URL + '" target="_blank" rel="noopener">Contact us about annual plans</a>' +
      '<button class="sst-btn sst-btn--ghost" id="sst-paid">Refresh my access</button>' +
      '<div class="sst-gate__foot"><button type="button" class="sst-btn sst-btn--ghost" id="sst-logout">Sign out</button><span role="alert"></span></div>' +
      '</div></div>');
    document.body.appendChild(gate);
    setTimeout(function () { try { gate.querySelector('.sst-btn').focus(); } catch (_) {} }, 0);
    gate.querySelector('#sst-paid').addEventListener('click', function () { location.reload(); });
    bindSignOut(gate.querySelector('#sst-logout'), gate.querySelector('[role="alert"]'));
  }

  // ---- trial banner (non-blocking) ----
  function showBanner(daysLeft) {
    if (document.getElementById('sst-banner')) return;
    var warn = daysLeft <= 2;
    var label = daysLeft <= 0 ? 'Your trial ends today'
      : daysLeft === 1 ? '<strong>1 day</strong> left in your trial'
      : '<strong>' + daysLeft + ' days</strong> left in your trial';
    var banner = el('<div class="sst-banner' + (warn ? ' sst-banner--warn' : '') + '" id="sst-banner" role="status">' +
      '<span>' + label + '</span>' +
      '<a href="' + SUPPORT_URL + '" id="sst-upgrade">Ask about annual plans</a>' +
      '<button class="sst-banner__x" id="sst-banner-x" title="Dismiss" aria-label="Dismiss trial banner">×</button>' +
      '</div>');
    document.body.insertBefore(banner, document.body.firstChild);
    banner.querySelector('#sst-banner-x').addEventListener('click', function () { banner.remove(); });
  }

  function cleanAuthParam() {
    if (!/[?&]auth=/.test(location.search)) return null;
    var m = location.search.match(/[?&]auth=([^&]+)/);
    var val = m ? m[1] : null;
    var clean = location.pathname + location.hash;
    history.replaceState(null, '', clean);
    return val;
  }

  function run() {
    var authParam = cleanAuthParam();
    fetch('/api/me', { cache: 'no-store', credentials: 'same-origin', headers: { accept: 'application/json' } })
      .then(function (r) {
        if (!r.ok) throw new Error('backend ' + r.status);
        var ct = r.headers.get('content-type') || '';
        if (ct.indexOf('application/json') === -1) throw new Error('non-json');
        return r.json();
      })
      .then(function (me) {
        var oauthMessage = Object.hasOwn(oauthMessages, authParam) ? oauthMessages[authParam] : '';
        if (!me.authenticated) {
          if (oauthMessage) { showLogin(oauthMessage, 'login'); return; }
          showLogin(authParam === 'expired' ? 'That sign-in link expired. Enter your email for a fresh one.'
            : authParam === 'invalid' ? 'That link was invalid. Enter your email to try again.' : null, new URLSearchParams(location.search).get('mode') === 'login' ? 'login' : 'trial');
          return;
        }
        showAccountMenu(me);
        if (!me.entitled) { showPaywall(); return; }
        document.dispatchEvent(new Event('sst:authenticated'));
        if (me.status === 'trial') showBanner(me.daysLeft);
        var settingsButton = document.getElementById('settings-btn');
        if (settingsButton) {
          settingsButton.addEventListener('click', function () {
            void showOAuthSettings(oauthMessage);
            oauthMessage = '';
          });
          if (oauthMessage) settingsButton.click();
        }
        // active or in-trial: app runs normally underneath.
      })
      .catch(function (err) {
        // Fail open: backend unavailable -> let the app run, no gate.
        console.warn('[sst gate] backend unavailable, failing open:', err.message);
      });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', run);
  } else {
    run();
  }
})();
