/* Fields save themselves. A Save button is for a decision, not a setting.

   Mark a form `data-autosave` and every change posts the whole form to the
   form's own action with `live=1` added, so there is one save path and one
   set of checks. The answer is JSON: {"ok": true} means saved; anything
   else carries {"error": "..."} and is said beside the form.

   A save that works says nothing where the change can be seen: a switch
   that moved, a choice that was picked, a color that repainted the page.
   Words typed into a box, which look the same saved or not, make the
   box's edge glow in the accent for a moment and then settle: no ticks,
   no toasts, and nothing that tells you about a change moves the page.
   The Save button is hidden once this script is running
   (not in CSS, so with scripts off the form still has a way to submit).
   A failure shows the button again, and the words of what went wrong
   stand where it was until the next save works.

   Saves on `change`, not on every keystroke: change fires when a field is
   finished with, which is what "as you finish with them" means. */
(function () {
  "use strict";
  function markFor(form) {
    var mark = form.querySelector(".autosave-mark");
    if (mark) return mark;
    mark = document.createElement("span");
    mark.className = "autosave-mark";
    mark.setAttribute("role", "status");
    var button = form.querySelector('button[type="submit"]:not([formaction]), input[type="submit"]:not([formaction])');
    if (button) button.parentNode.insertBefore(mark, button);
    else form.appendChild(mark);
    return mark;
  }

  function say(form, state, words) {
    var mark = markFor(form);
    if (state === "bad") {
      mark.setAttribute("data-state", "bad");
      mark.textContent = words;
    } else {
      mark.removeAttribute("data-state");
      mark.textContent = "";
    }
  }

  function glow(field) {
    if (!field || field.hasAttribute("data-paints")) return;
    if (field.closest(".color-pick") || /^(checkbox|radio|select-one|select-multiple|range|color|hidden)$/.test(field.type)) return;
    field.classList.remove("just-saved");
    void field.offsetWidth;
    field.classList.add("just-saved");
  }

  function buttonBack(form, hidden) {
    var button = form.querySelector('button[type="submit"]:not([formaction]), input[type="submit"]:not([formaction])');
    if (button) button.classList.toggle("autosave-hidden", hidden);
  }

  function save(form, field) {
    var data = new FormData(form);
    var files = form.querySelectorAll('input[type="file"]');
    for (var i = 0; i < files.length; i++) if (files[i].name) data.delete(files[i].name);
    data.set("live", "1");
    if (field && field.name) data.set("changed", field.name);

    fetch(form.getAttribute("action") || location.href, {
      method: "POST",
      body: data,
      headers: { "X-Requested-With": "XMLHttpRequest", "Accept": "application/json" },
      credentials: "same-origin",
    })
      .then(function (res) {
        return res.json().then(function (answer) { return { ok: res.ok, answer: answer }; });
      })
      .then(function (r) {
        if (r.ok && r.answer && r.answer.ok !== false && !r.answer.error) {
          buttonBack(form, true);
          say(form, "ok");
          glow(field);
          form.dispatchEvent(new CustomEvent("autosave:saved", { bubbles: true, detail: r.answer }));
          return;
        }
        buttonBack(form, false);
        say(form, "bad", (r.answer && r.answer.error) || tmSay('Not saved'));
      })
      .catch(function () {
        buttonBack(form, false);
        say(form, "bad", tmSay('Not saved. Check connection.'));
      });
  }

  function ready() {
    var forms = document.querySelectorAll("form[data-autosave]");
    for (var i = 0; i < forms.length; i++) {
      buttonBack(forms[i], true);
      markFor(forms[i]);
      forms[i].addEventListener("submit", function (event) {
        if (event.submitter && event.submitter.hasAttribute("formaction")) return;
        event.preventDefault();
        save(event.target, null);
      });
    }
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", ready);
  else ready();

  document.addEventListener("change", function (event) {
    var field = event.target;
    if (!field.name || field.type === "file") return;
    var form = field.form;
    if (!form || !form.hasAttribute("data-autosave")) return;
    save(form, field);
  });

})();
