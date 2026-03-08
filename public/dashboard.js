const token = localStorage.getItem('lasthope_token')
const cachedUser = JSON.parse(localStorage.getItem('lasthope_user') || 'null')
let currentUser = cachedUser

if (!token) {
  window.location.href = '/'
}

const userBadge = document.getElementById('userBadge')
const actionStatus = document.getElementById('actionStatus')
const adminPanel = document.getElementById('adminPanel')

const profileForm = document.getElementById('profileForm')
const incidentForm = document.getElementById('incidentForm')
const donationForm = document.getElementById('donationForm')
const zoneForm = document.getElementById('zoneForm')

const incidentRows = document.getElementById('incidentRows')
const payoutRows = document.getElementById('payoutRows')
const donationRows = document.getElementById('donationRows')
const userRows = document.getElementById('userRows')
const walletTotalAmount = document.getElementById('walletTotalAmount')
const walletCompletedAmount = document.getElementById('walletCompletedAmount')
const walletPendingAmount = document.getElementById('walletPendingAmount')
const walletScope = document.getElementById('walletScope')
const walletCompletedCount = document.getElementById('walletCompletedCount')
const walletTotalCount = document.getElementById('walletTotalCount')

document.getElementById('logoutBtn').addEventListener('click', () => {
  localStorage.removeItem('lasthope_token')
  localStorage.removeItem('lasthope_user')
  window.location.href = '/'
})

document.getElementById('refreshBtn').addEventListener('click', () => {
  bootstrap().catch((error) => setStatus(error.message, 'bad'))
})

function setStatus(message, type = 'warn') {
  actionStatus.textContent = message
  actionStatus.className = `status-box status-${type}`
}

function authHeaders() {
  return {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json'
  }
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: {
      ...authHeaders(),
      ...(options.headers || {})
    }
  })

  const data = await response.json().catch(() => ({}))
  if (!response.ok) {
    throw new Error(data.error || `Request failed (${response.status})`)
  }
  return data
}

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}

function renderPill(value) {
  const normalized = String(value || '').toLowerCase()
  return `<span class="pill ${normalized}">${escapeHtml(value || '-')}</span>`
}

function formatMinorUnits(value) {
  const amount = Number(value || 0)
  return `${amount.toLocaleString()} minor units`
}

function renderWalletSummary(summary) {
  walletTotalAmount.textContent = formatMinorUnits(
    summary.availableWalletAmountMinor ?? summary.walletDisplayedAmountMinor
  )
  walletCompletedAmount.textContent = formatMinorUnits(
    summary.completedDonationAmountMinor
  )
  walletPendingAmount.textContent = formatMinorUnits(summary.completedPayoutAmountMinor)
  walletScope.textContent = `Scope: ${summary.scope || 'user'}`
  walletCompletedCount.textContent = `Completed donations: ${
    summary.completedDonationCount || 0
  }`
  walletTotalCount.textContent = `Total payouts: ${summary.totalPayoutCount || 0}`
}

function setProfile(user) {
  const profile = user.profile || {}
  document.getElementById('profileFullName').value = profile.fullName || ''
  document.getElementById('profileCity').value = profile.city || ''
  document.getElementById('profileWalletAddress').value = profile.walletAddressUrl || ''
  document.getElementById('profileLatitude').value = profile.latitude ?? ''
  document.getElementById('profileLongitude').value = profile.longitude ?? ''
  document.getElementById('profileBio').value = profile.bio || ''

  userBadge.textContent = `${user.email} | role: ${user.role}`
  adminPanel.classList.toggle('hidden', user.role !== 'admin')
}

function renderIncidents(incidents) {
  if (!incidents.length) {
    incidentRows.innerHTML = '<tr><td colspan="5">No incidents yet.</td></tr>'
    return
  }

  incidentRows.innerHTML = incidents
    .map(
      (incident) => `
        <tr>
          <td>${incident.id}</td>
          <td>${escapeHtml(incident.title)}</td>
          <td>${renderPill(incident.risk_label)}</td>
          <td>${renderPill(incident.status)}</td>
          <td>${escapeHtml(incident.analysis_summary || '')}</td>
        </tr>
      `
    )
    .join('')
}

function renderPayouts(payouts) {
  if (!payouts.length) {
    payoutRows.innerHTML = '<tr><td colspan="6">No payouts yet.</td></tr>'
    return
  }

  payoutRows.innerHTML = payouts
    .map((payout) => {
      const approvalButton = payout.approval_url
        ? `<button class="btn btn-secondary" type="button" onclick="window.open('${payout.approval_url}', '_blank')">Open approval</button>`
        : '-'

      const finalizeDisabled =
        payout.status === 'completed' || payout.status === 'failed' ? 'disabled' : ''

      return `
        <tr>
          <td>${payout.id}</td>
          <td>${escapeHtml(payout.incident_title || `#${payout.incident_id}`)}</td>
          <td>${renderPill(payout.status)}</td>
          <td>${escapeHtml(payout.amount_minor || '-')}</td>
          <td>${approvalButton}</td>
          <td>
            <button class="btn btn-primary" type="button" ${finalizeDisabled}
              onclick="window.finalizePayout(${payout.id})">
              Finalize
            </button>
          </td>
        </tr>
      `
    })
    .join('')
}

function renderDonations(donations) {
  if (!donations.length) {
    donationRows.innerHTML = '<tr><td colspan="5">No donations yet.</td></tr>'
    return
  }

  donationRows.innerHTML = donations
    .map((donation) => {
      const approvalButton = donation.approval_url
        ? `<button class="btn btn-secondary" type="button" onclick="window.open('${donation.approval_url}', '_blank')">Open approval</button>`
        : '-'

      const finalizeDisabled =
        donation.status === 'completed' || donation.status === 'failed'
          ? 'disabled'
          : ''

      return `
        <tr>
          <td>${donation.id}</td>
          <td>${renderPill(donation.status)}</td>
          <td>${escapeHtml(donation.amount_minor || '-')}</td>
          <td>${approvalButton}</td>
          <td>
            <button class="btn btn-primary" type="button" ${finalizeDisabled}
              onclick="window.finalizeDonation(${donation.id})">
              Finalize
            </button>
          </td>
        </tr>
      `
    })
    .join('')
}

function renderUsers(users) {
  if (!users.length) {
    userRows.innerHTML = '<tr><td colspan="5">No users.</td></tr>'
    return
  }

  userRows.innerHTML = users
    .map(
      (user) => `
        <tr>
          <td>${user.id}</td>
          <td>${escapeHtml(user.email)}</td>
          <td>${renderPill(user.role)}</td>
          <td>${escapeHtml(user.city || '')}</td>
          <td>${user.incident_count || 0}</td>
        </tr>
      `
    )
    .join('')
}

async function loadIncidents() {
  const result = await api('/api/incidents')
  renderIncidents(result.incidents || [])
}

async function loadPayouts() {
  const result = await api('/api/payouts')
  renderPayouts(result.payouts || [])
}

async function loadDonations() {
  const result = await api('/api/donations')
  renderDonations(result.donations || [])
}

async function loadWalletSummary() {
  const result = await api('/api/wallet-summary')
  renderWalletSummary(result.summary || {})
}

async function loadAdminData() {
  if (!currentUser || currentUser.role !== 'admin') {
    return
  }

  const usersResult = await api('/api/admin/users')
  renderUsers(usersResult.users || [])
}

profileForm.addEventListener('submit', async (event) => {
  event.preventDefault()

  const formData = new FormData(profileForm)
  const payload = {
    fullName: String(formData.get('fullName') || '').trim(),
    city: String(formData.get('city') || '').trim(),
    walletAddressUrl: String(formData.get('walletAddressUrl') || '').trim(),
    latitude: Number(formData.get('latitude')),
    longitude: Number(formData.get('longitude')),
    bio: String(formData.get('bio') || '').trim()
  }

  try {
    const result = await api('/api/profile', {
      method: 'PUT',
      body: JSON.stringify(payload)
    })

    localStorage.setItem('lasthope_user', JSON.stringify(result.user))
    setProfile(result.user)
    setStatus('Profile updated.', 'ok')
  } catch (error) {
    setStatus(error.message, 'bad')
  }
})

incidentForm.addEventListener('submit', async (event) => {
  event.preventDefault()

  const formData = new FormData(incidentForm)
  const payload = {
    title: String(formData.get('title') || '').trim(),
    description: String(formData.get('description') || '').trim(),
    amountMinor: formData.get('amountMinor') ? Number(formData.get('amountMinor')) : undefined
  }

  if (formData.get('latitude')) {
    payload.latitude = Number(formData.get('latitude'))
  }
  if (formData.get('longitude')) {
    payload.longitude = Number(formData.get('longitude'))
  }

  try {
    setStatus('Analyzing and creating payout grant...', 'warn')
    const result = await api('/api/incidents', {
      method: 'POST',
      body: JSON.stringify(payload)
    })

    incidentForm.reset()
    await loadIncidents()
    await loadPayouts()
    await loadDonations()
    await loadWalletSummary()

    const aiInsight = result.analysis?.ai?.available
      ? ` Gemini severity ${result.analysis.ai.severity}/10, radius ${result.analysis.ai.radiusKm}km (${result.analysis.ai.disasterType}), suggested payout per person ${result.analysis.recommendedPayoutPerPersonMinor}.`
      : ''

    if (result.payout?.approvalUrl) {
      setStatus(
        `Risk ${result.analysis.label.toUpperCase()} (${result.analysis.score}).${aiInsight} Open approval URL, approve grant, then click Finalize.`,
        'ok'
      )
      window.open(result.payout.approvalUrl, '_blank')
    } else {
      setStatus(
        `Incident stored with risk ${result.analysis.label.toUpperCase()} (${result.analysis.score}).${aiInsight}`,
        'ok'
      )
    }
  } catch (error) {
    setStatus(error.message, 'bad')
  }
})

if (donationForm) {
  donationForm.addEventListener('submit', async (event) => {
    event.preventDefault()

    const formData = new FormData(donationForm)
    const payload = {
      amountMinor: Number(formData.get('amountMinor'))
    }

    try {
      setStatus('Starting donation grant request...', 'warn')
      const result = await api('/api/donations/start', {
        method: 'POST',
        body: JSON.stringify(payload)
      })

      donationForm.reset()
      await loadDonations()
      await loadWalletSummary()

      if (result.donation?.approvalUrl) {
        setStatus(
          `Donation #${result.donation.id} created. Approve in wallet and then finalize from this dashboard.`,
          'ok'
        )
        window.open(result.donation.approvalUrl, '_blank')
      } else {
        setStatus('Donation created.', 'ok')
      }
    } catch (error) {
      setStatus(error.message, 'bad')
    }
  })
}

if (zoneForm) {
  zoneForm.addEventListener('submit', async (event) => {
    event.preventDefault()

    const formData = new FormData(zoneForm)
    const payload = {
      name: String(formData.get('name') || '').trim(),
      radiusKm: Number(formData.get('radiusKm')),
      severity: Number(formData.get('severity')),
      latitude: Number(formData.get('latitude')),
      longitude: Number(formData.get('longitude'))
    }

    try {
      await api('/api/admin/danger-zones', {
        method: 'POST',
        body: JSON.stringify(payload)
      })
      zoneForm.reset()
      await loadAdminData()
      setStatus('Danger zone created.', 'ok')
    } catch (error) {
      setStatus(error.message, 'bad')
    }
  })
}

window.finalizePayout = async function finalizePayout(payoutId) {
  try {
    setStatus(`Finalizing payout #${payoutId}...`, 'warn')
    await api(`/api/payouts/${payoutId}/finalize`, {
      method: 'POST'
    })

    await loadIncidents()
    await loadPayouts()
    await loadDonations()
    await loadWalletSummary()
    if (currentUser && currentUser.role === 'admin') {
      await loadAdminData()
    }

    setStatus(`Payout #${payoutId} finalized successfully.`, 'ok')
  } catch (error) {
    setStatus(error.message, 'bad')
  }
}

window.finalizeDonation = async function finalizeDonation(donationId) {
  try {
    setStatus(`Finalizing donation #${donationId}...`, 'warn')
    await api(`/api/donations/${donationId}/finalize`, {
      method: 'POST'
    })

    await loadDonations()
    await loadWalletSummary()
    setStatus(`Donation #${donationId} finalized successfully.`, 'ok')
  } catch (error) {
    setStatus(error.message, 'bad')
  }
}

async function bootstrap() {
  const me = await api('/api/me')
  currentUser = me.user
  localStorage.setItem('lasthope_user', JSON.stringify(me.user))
  setProfile(me.user)
  await loadIncidents()
  await loadPayouts()
  await loadDonations()
  await loadWalletSummary()
  if (me.user.role === 'admin') {
    await loadAdminData()
  }
  setStatus('Dashboard ready.', 'ok')
}

bootstrap().catch((error) => {
  setStatus(error.message, 'bad')
  if (error.message.includes('Invalid or expired token')) {
    localStorage.removeItem('lasthope_token')
    localStorage.removeItem('lasthope_user')
    window.location.href = '/'
  }
})
