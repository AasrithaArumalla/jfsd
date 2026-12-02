const state = { assets: [], handovers: [] };
const $ = s => document.querySelector(s);
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' })[c]);
let loading = false;
let refreshTimer;
async function api(url, options = {}) {
    const res = await fetch(url, options);
    let data;
    try {
        data = await res.json();
    } catch {
        throw new Error('Invalid server response.');
    }
    if (!res.ok) throw new Error(data.error || 'Something went wrong.');
    return data;
}
function assetById(id) {
    return state.assets.find(a => a.id === Number(id));
}
function statusClass(status) {
    return String(status || '').toLowerCase().replace(' approval', '').replaceAll(' ', '-');
}
function setView(view) {
    document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === view));
    document.querySelectorAll('nav button').forEach(b => b.classList.toggle('active', b.dataset.view === view));
    $('#breadcrumb').textContent = view === 'dashboard' ? 'OVERVIEW' : view.toUpperCase();
    $('#page-title').textContent = view === 'dashboard' ? 'Good morning, Coordinator' : view === 'assets' ? 'Club asset register' : 'Handover requests';
    $('#quick-action').style.display = view === 'assets' ? 'none' : '';
}
function renderAssets() {
    const q = $('#asset-search').value.toLowerCase();
    const list = state.assets.filter(a => Object.values(a).join(' ').toLowerCase().includes(q));
    $('#asset-list').innerHTML = list.length
        ? list.map(a => `<tr><td><div class="asset-name">${esc(a.name)}</div><div class="asset-sub">${esc(a.category)}</div></td><td>${esc(a.code)}</td><td>${esc(a.condition)}</td><td>${esc(a.location)}</td><td>${esc(a.holder)}</td><td><span class="tag ${statusClass(a.status)}">${esc(a.status)}</span></td></tr>`).join('')
        : '<tr><td colspan="6" class="empty">No assets match your search.</td></tr>';
}
function renderHandovers() {
    $('#handover-list').innerHTML = state.handovers.length
        ? state.handovers.slice().sort((a, b) => b.id - a.id).map(h => {
            const a = assetById(h.assetId) || {};
            return `<tr><td><div class="asset-name">${esc(a.name || 'Removed asset')}</div><div class="asset-sub">${esc(a.code || '')}</div></td><td>${esc(h.from)} <span class="asset-sub">→</span> ${esc(h.to)}</td><td>${esc(h.club)}</td><td>${esc(h.createdAt)}</td><td>${esc(h.dueDate)}</td><td><span class="tag ${statusClass(h.status)}">${esc(h.status)}</span></td><td>${h.status === 'Pending approval' ? `<button class="primary approve" data-approve="${esc(h.id)}">Approve</button>` : ''}</td></tr>`;
        }).join('')
        : '<tr><td colspan="7" class="empty">No handovers yet.</td></tr>';
}
async function load() {
    if (loading) return;
    loading = true;
    try {
        const [dashboard, assets, handovers] = await Promise.all([
            api('/api/dashboard'),
            api('/api/assets'),
            api('/api/handovers')
        ]);
        state.assets = assets;
        state.handovers = handovers;
        ['total', 'available', 'assigned', 'pending'].forEach(k => {
            $(`#${k}`).textContent = dashboard[k];
        });
        $('#activity').innerHTML = dashboard.recent.length
            ? dashboard.recent.map(h => {
                const a = assetById(h.assetId) || {};
                return `<div class="activity-row"><div class="avatar">${esc(String(h.to || '?').slice(0, 1))}</div><div><b>${esc(a.name || 'Asset')} transfer requested</b><p>${esc(h.from)} → ${esc(h.to)} · ${esc(h.club)}</p></div><span class="tag ${statusClass(h.status)}">${esc(h.status)}</span></div>`;
            }).join('')
            : '<p class="empty">No activity yet.</p>';
        renderAssets();
        renderHandovers();
    } finally {
        loading = false;
    }
}

function toast(message) {
    const el = $('#toast');
    el.textContent = message;
    el.className = 'show';
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => el.className = '', 2600);
}

function closeModal() {
    $('#form-error').textContent = '';
    $('#modal').close();
}

function openAsset() {
    $('#form-error').textContent = '';
    $('#modal-kicker').textContent = 'ASSET REGISTER';
    $('#modal-title').textContent = 'Add an asset';
    $('#submit-form').textContent = 'Add asset';

    $('#form-fields').innerHTML = `
        <div class="field-grid">
            <div class="field">
                <label>Asset name *</label>
                <input name="name" required placeholder="e.g., DSLR camera">
            </div>
            <div class="field">
                <label>Asset ID *</label>
                <input name="code" required placeholder="e.g., MED-015">
            </div>
            <div class="field">
                <label>Category</label>
                <select name="category">
                    <option>Media</option>
                    <option>Events</option>
                    <option>Technical</option>
                    <option>Branding</option>
                    <option>Sports</option>
                    <option>Other</option>
                </select>
            </div>
            <div class="field">
                <label>Condition</label>
                <select name="condition">
                    <option>Excellent</option>
                    <option selected>Good</option>
                    <option>Fair</option>
                    <option>Needs repair</option>
                </select>
            </div>
        </div>
        <div class="field-grid one" style="margin-top:15px">
            <div class="field">
                <label>Storage location</label>
                <input name="location" placeholder="e.g., Club Store Room">
            </div>
        </div>`;

    $('#modal-form').dataset.type = 'asset';
    $('#submit-form').disabled = false;
    $('#modal').showModal();
}

function openHandover() {
    if (!state.assets.length) {
        toast('Add an asset before creating a handover.');
        return;
    }

    const choices = state.assets.map(a =>
        `<option value="${esc(a.id)}">${esc(a.name)} — ${esc(a.code)} (${esc(a.holder)})</option>`
    ).join('');

    $('#form-error').textContent = '';
    $('#modal-kicker').textContent = 'TRANSFER REQUEST';
    $('#modal-title').textContent = 'Create a handover';
    $('#submit-form').textContent = 'Send for approval';

    $('#form-fields').innerHTML = `
        <div class="field-grid one">
            <div class="field">
                <label>Asset *</label>
                <select name="assetId" required>
                    ${choices}
                </select>
            </div>
        </div>
        <div class="field-grid" style="margin-top:15px">
            <div class="field">
                <label>Outgoing member *</label>
                <input name="from" required placeholder="Name of current holder">
            </div>
            <div class="field">
                <label>Incoming member *</label>
                <input name="to" required placeholder="Name of new holder">
            </div>
            <div class="field">
                <label>Club</label>
                <input name="club" placeholder="e.g., Photography Club">
            </div>
            <div class="field">
                <label>Return by *</label>
                <input type="date" name="dueDate" required>
            </div>
            <div class="field">
                <label>Handover condition</label>
                <select name="condition">
                    <option>Excellent</option>
                    <option selected>Good</option>
                    <option>Fair</option>
                    <option>Needs repair</option>
                </select>
            </div>
        </div>
        <div class="field-grid one" style="margin-top:15px">
            <div class="field">
                <label>Notes</label>
                <textarea name="notes" placeholder="Accessories, condition details, or instructions…"></textarea>
            </div>
        </div>`;

    $('#modal-form').dataset.type = 'handover';
    $('#submit-form').disabled = false;
    $('#modal').showModal();
}

document.querySelectorAll('[data-view]').forEach(b => {
    b.addEventListener('click', () => setView(b.dataset.view));
});

$('#quick-action').addEventListener('click', openHandover);
$('#add-asset').addEventListener('click', openAsset);
document.querySelector('[data-action="new-handover"]').addEventListener('click', openHandover);
$('#asset-search').addEventListener('input', renderAssets);

$('#handover-list').addEventListener('click', async e => {
    const button = e.target.closest('[data-approve]');
    if (!button) return;

    const id = button.dataset.approve;

    if (!confirm('Are you sure you want to approve this handover?')) return;

    button.disabled = true;

    try {
        await api(`/api/handovers/${id}/approve`, { method: 'PATCH' });
        toast('Handover approved and asset holder updated.');
        await load();
    } catch (err) {
        toast(err.message);
        button.disabled = false;
    }
});

$('#modal-form').addEventListener('submit', async e => {
    e.preventDefault();

    const f = e.currentTarget;

    if (e.submitter?.value === 'cancel') {
        closeModal();
        return;
    }

    if (!f.reportValidity()) return;

    const submitButton = $('#submit-form');
    const originalText = submitButton.textContent;
    submitButton.disabled = true;
    submitButton.textContent = 'Saving...';
    $('#form-error').textContent = '';

    const values = Object.fromEntries(new FormData(f));

    try {
        await api(
            f.dataset.type === 'asset' ? '/api/assets' : '/api/handovers',
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(values)
            }
        );

        closeModal();
        toast(f.dataset.type === 'asset'
            ? 'Asset added to the register.'
            : 'Request sent for approval.');

        await load();
    } catch (err) {
        $('#form-error').textContent = err.message;
    } finally {
        submitButton.disabled = false;
        submitButton.textContent = originalText;
    }
});

$('#modal').addEventListener('click', e => {
    if (e.target === $('#modal')) closeModal();
});

load().catch(err => toast(`Could not load data: ${err.message}`));

refreshTimer = setInterval(() => {
    load().catch(() => toast('Could not refresh data. Check your connection.'));
}, 8000);
