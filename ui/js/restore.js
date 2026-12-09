/* Restore sends the chosen backup file as the body of one request, so a
   file of many gigabytes is read from disk by the browser as it goes and
   never held in the page. A problem is said in red under the box and
   nothing moves; on success the page is loaded again to show the result. */
(function () {
  "use strict";
  function say(form, words) {
    var box = form.querySelector(".field");
    var input = form.querySelector('input[type="file"]');
    var p = form.querySelector("p.error");
    if (!p) {
      p = document.createElement("p");
      p.className = "error";
      p.id = input.id + "-error";
      box.appendChild(p);
    }
    p.setAttribute("role", "alert");
    p.textContent = words || "\u00a0";
    box.classList.toggle("has-error", Boolean(words));
    if (words) {
      input.setAttribute("aria-invalid", "true");
      input.setAttribute("aria-describedby", p.id);
    } else {
      input.removeAttribute("aria-invalid");
      input.removeAttribute("aria-describedby");
    }
  }

  function send(form) {
    var input = form.querySelector('input[type="file"]');
    var button = form.querySelector('button[type="submit"]');
    var file = input.files && input.files[0];
    if (!file) { say(form, tmSay('Choose a file')); return; }
    say(form, "");
    button.disabled = true;
    var headers = { "Content-Type": "application/octet-stream", "X-Requested-With": "XMLHttpRequest", "Accept": "application/json" };
    var pass = form.querySelector('input[name="passphrase"]');
    if (pass && pass.value) headers["X-Passphrase"] = encodeURIComponent(pass.value);
    fetch(form.getAttribute("action"), {
      method: "POST",
      body: file,
      headers: headers,
      credentials: "same-origin",
    })
      .then(function (res) {
        return res.json().then(function (answer) { return { ok: res.ok, answer: answer }; });
      })
      .then(function (r) {
        if (r.ok && r.answer && r.answer.ok && !r.answer.error) { location.reload(); return; }
        button.disabled = false;
        say(form, (r.answer && r.answer.error) || tmSay('Restore failed'));
      })
      .catch(function () {
        button.disabled = false;
        say(form, tmSay('Restore failed. Check file and connection.'));
      });
  }

  function ready() {
    var forms = document.querySelectorAll("form[data-restore]");
    for (var i = 0; i < forms.length; i++) {
      forms[i].addEventListener("submit", function (event) {
        event.preventDefault();
        send(event.target);
      });
    }
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", ready);
  else ready();
})();
