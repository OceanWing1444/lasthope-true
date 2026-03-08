const authStatus = document.getElementById('authStatus')
const registerForm = document.getElementById('registerForm')
const loginForm = document.getElementById('loginForm')
const tabButtons = document.querySelectorAll('.tab-btn')

function setStatus(message, type = 'warn') {
  authStatus.textContent = message
  authStatus.className = `status-box status-${type}`
}

function setTab(tabName) {
  tabButtons.forEach((button) => {
    button.classList.toggle('active', button.dataset.tab === tabName)
  })

  registerForm.classList.toggle('hidden', tabName !== 'register')
  loginForm.classList.toggle('hidden', tabName !== 'login')
}

async function request(path, payload) {
  const response = await fetch(path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(payload)
  })

  const data = await response.json().catch(() => ({}))

  if (!response.ok) {
    throw new Error(data.error || `Request failed with status ${response.status}`)
  }

  return data
}

function saveSession(token, user) {
  localStorage.setItem('lasthope_token', token)
  localStorage.setItem('lasthope_user', JSON.stringify(user))
}

for (const button of tabButtons) {
  button.addEventListener('click', () => {
    setTab(button.dataset.tab)
    setStatus(`Switched to ${button.dataset.tab} form.`, 'ok')
  })
}

registerForm.addEventListener('submit', async (event) => {
  event.preventDefault()

  const formData = new FormData(registerForm)
  const payload = {
    email: String(formData.get('email') || '').trim(),
    password: String(formData.get('password') || ''),
    fullName: String(formData.get('fullName') || '').trim(),
    city: String(formData.get('city') || '').trim(),
    walletAddressUrl: String(formData.get('walletAddressUrl') || '').trim(),
    latitude: Number(formData.get('latitude')),
    longitude: Number(formData.get('longitude')),
    bio: String(formData.get('bio') || '').trim()
  }

  try {
    setStatus('Creating account and profile...', 'warn')
    const result = await request('/api/auth/register', payload)
    saveSession(result.token, result.user)
    setStatus('Account created. Redirecting to dashboard...', 'ok')
    window.location.href = '/dashboard'
  } catch (error) {
    setStatus(error.message, 'bad')
  }
})

loginForm.addEventListener('submit', async (event) => {
  event.preventDefault()

  const formData = new FormData(loginForm)
  const payload = {
    email: String(formData.get('email') || '').trim(),
    password: String(formData.get('password') || '')
  }

  try {
    setStatus('Checking credentials...', 'warn')
    const result = await request('/api/auth/login', payload)
    saveSession(result.token, result.user)
    setStatus('Login successful. Redirecting...', 'ok')
    window.location.href = '/dashboard'
  } catch (error) {
    setStatus(error.message, 'bad')
  }
})

setTab('register')
setStatus('Register a new user or login as admin.', 'warn')
