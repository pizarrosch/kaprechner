// KAPrechner – Wartelisten-Formular
(function () {
  var form = document.getElementById('warteliste');
  var msg = form.querySelector('.form-msg');
  var button = form.querySelector('button[type="submit"]');
  var year = document.getElementById('year');
  if (year) year.textContent = String(new Date().getFullYear());

  function show(text, kind) {
    msg.textContent = text;
    msg.className = 'form-msg ' + (kind || '');
  }

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    var email = form.email.value.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      show('Bitte gib eine gültige E-Mail-Adresse ein.', 'err');
      form.email.focus();
      return;
    }
    if (!form.consent.checked) {
      show('Bitte bestätige, dass wir dich per E-Mail informieren dürfen.', 'err');
      return;
    }

    var instruments = Array.prototype.slice
      .call(form.querySelectorAll('input[name="instruments"]:checked'))
      .map(function (el) { return el.value; });

    button.disabled = true;
    show('Wird gespeichert …');

    fetch('/api/waitlist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: email,
        trades: form.trades.value,
        instruments: instruments,
        consent: true,
        website: form.website.value
      })
    })
      .then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (data) {
          if (!res.ok) throw new Error(data.error || 'Unbekannter Fehler');
          return data;
        });
      })
      .then(function () {
        form.classList.add('done');
        show('Danke! Du stehst auf der Warteliste. Wir melden uns, sobald KAPrechner startet – mit deinem Frühbucherpreis.', 'ok');
      })
      .catch(function (err) {
        show(err.message === 'Failed to fetch'
          ? 'Keine Verbindung. Bitte versuche es gleich noch einmal.'
          : err.message, 'err');
      })
      .finally(function () { button.disabled = false; });
  });
})();
