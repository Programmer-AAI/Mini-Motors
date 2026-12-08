(() => {
  const form = document.querySelector('#admin-login-form');
  const message = document.querySelector('#admin-login-message');
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const button = form.querySelector('button[type="submit"]');
    const data = new FormData(form);
    button.disabled = true;
    message.textContent = '';
    try {
      const response = await fetch('/api/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ email: data.get('email'), password: data.get('password') })
      });
      const payload = await response.json().catch(() => ({}));
      form.elements.password.value = '';
      if (!response.ok) throw new Error(payload.error || 'Unable to sign in.');
      window.location.replace('/admin');
    } catch (error) {
      message.textContent = error.message;
      button.disabled = false;
      form.elements.password.focus();
    }
  });
})();
