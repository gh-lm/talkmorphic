// Passkeys in the browser: making one on Account or at the second step, and

(function () {
  var pkc = window.PublicKeyCredential;

  function enc(buf) {
    var s = "";
    var b = new Uint8Array(buf);
    for (var i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
    return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  function dec(s) {
    var t = atob(String(s).replace(/-/g, "+").replace(/_/g, "/"));
    var b = new Uint8Array(t.length);
    for (var i = 0; i < t.length; i++) b[i] = t.charCodeAt(i);
    return b.buffer;
  }

  function say(box, words) {
    var err = box.querySelector(":scope > .error");
    if (!err) {
      err = document.createElement("p");
      err.className = "error";
      box.appendChild(err);
    }
    err.textContent = words;
    box.classList.toggle("has-error", Boolean(words));
  }

  function whyNot(err) {
    if (err && err.name === "NotAllowedError") return tmSay('Cancelled');
    if (err && err.name === "InvalidStateError") return tmSay('Passkey already added');
    if (err && err.name === "SecurityError") return tmSay('Passkeys unavailable on this address');
    return (err && err.message) || tmSay('Failed. Try again.');
  }

  function options(url) {
    return fetch(url, { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: "{}" })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { if (!r.ok || !j.ok) throw new Error(j.error || tmSay('Failed. Try again.')); return j.options; }); });
  }

  function fill(form, values) {
    Object.keys(values).forEach(function (k) {
      var input = form.querySelector('input[type=hidden][name="' + k + '"]');
      if (input) input.value = values[k];
    });
  }

  document.querySelectorAll('form[data-passkey="create"]').forEach(function (form) {
    var box = form.querySelector(".field") || form;
    form.addEventListener("submit", function (ev) {
      ev.preventDefault();
      var button = form.querySelector('button[type="submit"]');
      if (!pkc || !navigator.credentials) return say(box, tmSay('Passkeys not supported'));
      if (button) button.disabled = true;
      say(box, "");
      options(form.dataset.options).then(function (o) {
        o.challenge = dec(o.challenge);
        o.user.id = dec(o.user.id);
        o.excludeCredentials = (o.excludeCredentials || []).map(function (c) { return { type: c.type, id: dec(c.id) }; });
        return navigator.credentials.create({ publicKey: o });
      }).then(function (cred) {
        fill(form, { id: cred.id, clientDataJSON: enc(cred.response.clientDataJSON), attestationObject: enc(cred.response.attestationObject) });
        form.submit();
      }).catch(function (err) {
        if (button) button.disabled = false;
        say(box, whyNot(err));
      });
    });
  });

  var getButton = document.querySelector('[data-passkey="get"]');
  if (!getButton) return;
  var form = document.getElementById(getButton.dataset.form);
  var box = getButton.closest(".passkey-door") || getButton.parentNode;
  var waiting = null;

  function send(cred) {
    var r = cred.response;
    fill(form, {
      id: cred.id, clientDataJSON: enc(r.clientDataJSON), authenticatorData: enc(r.authenticatorData),
      signature: enc(r.signature), userHandle: r.userHandle ? enc(r.userHandle) : "",
    });
    form.submit();
  }

  function ask(conditional) {
    if (waiting) waiting.abort();
    var ctl = new AbortController();
    waiting = ctl;
    return options(getButton.dataset.options).then(function (o) {
      o.challenge = dec(o.challenge);
      var req = { publicKey: o, signal: ctl.signal };
      if (conditional) req.mediation = "conditional";
      return navigator.credentials.get(req);
    }).then(function (cred) { if (cred) send(cred); });
  }

  if (!pkc || !navigator.credentials) {
    getButton.disabled = true;
    say(box, tmSay('Passkeys not supported'));
    return;
  }
  getButton.addEventListener("click", function () {
    say(box, "");
    getButton.disabled = true;
    ask(false).catch(function (err) { getButton.disabled = false; if (err && err.name !== "AbortError") say(box, whyNot(err)); });
  });
  if (pkc.isConditionalMediationAvailable && document.querySelector('input[autocomplete~="webauthn"]')) {
    pkc.isConditionalMediationAvailable().then(function (yes) { if (yes) ask(true).catch(function () {}); }).catch(function () {});
  }
})();
