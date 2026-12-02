'use strict';

const state = { assets: [], handovers: [] };
const VIEWS = ['dashboard', 'assets', 'handovers'];
const STORE = 'Club Store';
const CATEGORIES = ['Media', 'Events', 'Technical', 'Branding', 'Sports', 'Other'];
const CONDITIONS = ['Excellent', 'Good', 'Fair', 'Needs repair'];

const $ = s => document.querySelector(s);
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[c]);

let loading = false;
let reloadQueued = false;
let refreshFailed = false;
let pressStartedOnBackdrop = false;

/* ---------- helpers ---------- */

async function api(url, options = {}) {
    let res;
    try {
        res = await fetch(url, options);
    } catch {
        throw new Error('Cannot reach the server. Check your connection.');
    }
    let data;
    try {
        data = await res.json();
    } catch {
        throw new Error('Invalid server response.');
    }
    if (!res.ok) throw new Error(data.error || 'Something went wrong.');
    return data;
}

function today() {
    const d = new Date();
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function greeting() {
    const h = new Date().getHours();
    return `${h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'}, Coordinator`;
}

const assetById = id => state.assets.find(a => a.id === Number(id));

const pendingAssetIds = () => new Set(
    state.handovers.filter(h => h.status === 'Pending approval').map(h => Number(h.assetId))
);

function statusClass(status) {
    return String(status || '').toLowerCase().replace(' approval', '').replaceAll(' ', '-');
}

const options = (list, selected) =>
    list.map(v => `<option${v === selected ? ' selected' : ''}>${esc(v)}</option>`).join('');

function toast(message) {
    const el = $('#toast');
    el.textContent = message;
    el.className = 'show';
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => { el.className = ''; }, 2600);
}

/* ---------- views ---------- */

function setView(view, { updateHash = true } = {}) {
    if (!VIEWS.includes(view)) view = 'dashboard';

    document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === view));
    document.querySelectorAll('nav button').forEach(b => {
        const active = b.dataset.view === view;
        b.classList.toggle('active', active);
        if (active) b.setAttribute('aria-current', 'page');
        else b.removeAttribute('aria-current');
    });

    $('#breadcrumb').textContent = view === 'dashboard' ? 'OVERVIEW' : view.toUpperCase();
    $('#page-title').textContent =
        view === 'dashboard' ? greeting() :
        view === 'assets' ? 'Club asset register' : 'Handover requests';
    $('#quick-action').style.display = view === 'assets' ? 'none' : '';

    if (updateHash && location.hash !== `#${view}`) {
        history.replaceState(null, '', `#${view}`);
    }
}

function renderAssets() {
    const q = $('#asset-search').value.trim().toLowerCase();
    const pending = pendingAssetIds();

    const list = state.assets.filter(a =>
        [a.name, a.category, a.code, a.condition, a.location, a.holder, a.status]
            .join(' ').toLowerCase().includes(q)
    );

    $('#asset-list').innerHTML = list.length
        ? list.map(a => {
            const canReturn = a.status === 'Assigned' && !pending.has(a.id);
            return `<tr>
                <td><div class="asset-name">${esc(a.name)}</div><div class="asset-sub">${esc(a.category)}</div></td>
                <td>${esc(a.code)}</td>
                <td>${esc(a.condition)}</td>
                <td>${esc(a.location)}</td>
                <td>${esc(a.holder)}</td>
                <td><span class="tag ${statusClass(a.status)}">${esc(a.status)}</span></td>
                <td><div class="row-actions">${canReturn
                    ? `<button type="button" class="secondary approve" data-return="${esc(a.id)}">Return to store</button>`
                    : ''}</div></td>
            </tr>`;
        }).join('')
        : '<tr><td colspan="7" class="empty">No assets match your search.</td></tr>';
}

function renderHandovers() {
    $('#handover-list').innerHTML = state.handovers.length
        ? state.handovers.slice().sort((a, b) => b.id - a.id).map(h => {
            const a = assetById(h.assetId) || {};
            const isPending = h.status === 'Pending approval';
            return `<tr>
                <td><div class="asset-name">${esc(a.name || 'Removed asset')}</div><div class="asset-sub">${esc(a.code || '')}</div></td>
                <td>${esc(h.from)} <span class="asset-sub">→</span> ${esc(h.to)}</td>
                <td>${esc(h.club)}</td>
                <td>${esc(h.createdAt)}</td>
                <td>${esc(h.dueDate)}</td>
                <td><span class="tag ${statusClass(h.status)}">${esc(h.status)}</span></td>
                <td>${isPending ? `<div class="row-actions">
                    <button type="button" class="primary approve" data-approve="${esc(h.id)}">Approve</button>
                    <button type="button" class="secondary approve" data-reject="${esc(h.id)}">Reject</button>
                </div>` : ''}</td>
            </tr>`;
        }).join('')
        : '<tr><td colspan="7" class="empty">No handovers yet.</td></tr>';
}

function activityText(h, assetName) {
    if (h.status === 'Completed') return `${assetName} transfer completed`;
    if (h.status === 'Rejected') return `${assetName} request rejected`;
    return `${assetName} transfer requested`;
}

/* ---------- data loading ---------- */

async function load() {
    if (loading) {          // don't drop the request – run again when this one ends
        reloadQueued = true;
        return;
    }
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
                return `<div class="activity-row">
                    <div class="avatar">${esc(String(h.to || '?').slice(0, 1).toUpperCase())}</div>
                    <div><b>${esc(activityText(h, a.name || 'Asset'))}</b><p>${esc(h.from)} → ${esc(h.to)} · ${esc(h.club)}</p></div>
                    <span class="tag ${statusClass(h.status)}">${esc(h.status)}</span>
                </div>`;
            }).join('')
            : '<p class="empty">No activity yet.</p>';

        renderAssets();
        renderHandovers();
    } finally {
        loading = false;
        if (reloadQueued) {
            reloadQueued = false;
            load().catch(() => {});
        }
    }
}

function refresh() {
    load()
        .then(() => { refreshFailed = false; })
        .catch(() => {
            if (!refreshFailed) {           // one toast per outage, not every 8 seconds
                refreshFailed = true;
                toast('Could not refresh data. Check your connection.');
            }
        });
}

/* ---------- modal ---------- */

function closeModal() {
    $('#form-error').textContent = '';
    if ($('#modal').open) $('#modal').close();
}

function openAsset() {
    $('#form-error').textContent = '';
    $('#modal-kicker').textContent = 'ASSET REGISTER';
    $('#modal-title').textContent = 'Add an asset';
    $('#submit-form').textContent = 'Add asset';

    $('#form-fields').innerHTML = `
        <div class="field-grid">
            <div class="field">
                <label for="f-name">Asset name *</label>
                <input id="f-name" name="name" required maxlength="100" placeholder="e.g., DSLR camera">
            </div>
            <div class="field">
                <label for="f-code">Asset ID *</label>
                <input id="f-code" name="code" required maxlength="30" placeholder="e.g., MED-015">
            </div>
            <div class="field">
                <label for="f-category">Category</label>
                <select id="f-category" name="category">${options(CATEGORIES, 'Media')}</select>
            </div>
            <div class="field">
                <label for="f-condition">Condition</label>
                <select id="f-condition" name="condition">${options(CONDITIONS, 'Good')}</select>
            </div>
        </div>
        <div class="field-grid one" style="margin-top:15px">
            <div class="field">
                <label for="f-location">Storage location</label>
                <input id="f-location" name="location" maxlength="100" placeholder="e.g., Club Store Room">
            </div>
        </div>`;

    $('#modal-form').dataset.type = 'asset';
    $('#submit-form').disabled = false;
    $('#modal').showModal();
    $('#f-name').focus();
}

function openHandover() {
    if (!state.assets.length) {
        toast('Add an asset before creating a handover.');
        return;
    }

    const pending = pendingAssetIds();
    if (state.assets.every(a => pending.has(a.id))) {
        toast('Every asset already has a pending request.');
        return;
    }

    const choices = state.assets.map(a => {
        const isPending = pending.has(a.id);
        return `<option value="${esc(a.id)}"${isPending ? ' disabled' : ''}>${esc(a.name)} — ${esc(a.code)} (${esc(a.holder)})${isPending ? ' · pending request' : ''}</option>`;
    }).join('');

    $('#form-error').textContent = '';
    $('#modal-kicker').textContent = 'TRANSFER REQUEST';
    $('#modal-title').textContent = 'Create a handover';
    $('#submit-form').textContent = 'Send for approval';

    $('#form-fields').innerHTML = `
        <div class="field-grid one">
            <div class="field">
                <label for="f-assetId">Asset *</label>
                <select id="f-assetId" name="assetId" required>${choices}</select>
            </div>
        </div>
        <div class="field-grid" style="margin-top:15px">
            <div class="field">
                <label for="f-from">Outgoing member (current holder)</label>
                <input id="f-from" name="from" readonly>
            </div>
            <div class="field">
                <label for="f-to">Incoming member *</label>
                <input id="f-to" name="to" required maxlength="80" placeholder="Name of new holder">
            </div>
            <div class="field">
                <label for="f-club">Club</label>
                <input id="f-club" name="club" maxlength="80" placeholder="e.g., Photography Club">
            </div>
            <div class="field">
                <label for="f-dueDate">Return by *</label>
                <input id="f-dueDate" type="date" name="dueDate" required min="${today()}">
            </div>
            <div class="field">
                <label for="f-condition">Handover condition</label>
                <select id="f-condition" name="condition">${options(CONDITIONS, 'Good')}</select>
            </div>
        </div>
        <div class="field-grid one" style="margin-top:15px">
            <div class="field">
                <label for="f-notes">Notes</label>
                <textarea id="f-notes" name="notes" maxlength="500" placeholder="Accessories, condition details, or instructions…"></textarea>
            </div>
        </div>`;

    const select = $('#f-assetId');
    const from = $('#f-from');
    const syncOutgoing = () => {
        const a = assetById(select.value);
        from.value = a ? (a.status === 'Available' ? STORE : a.holder) : '';
    };
    select.addEventListener('change', syncOutgoing);
    syncOutgoing();

    $('#modal-form').dataset.type = 'handover';
    $('#submit-form').disabled = false;
    $('#modal').showModal();
    $('#f-to').focus();
}

/* ---------- events ---------- */

document.querySelectorAll('[data-view]').forEach(b => {
    b.addEventListener('click', () => setView(b.dataset.view));
});
window.addEventListener('hashchange', () => setView(location.hash.slice(1), { updateHash: false }));

$('#quick-action').addEventListener('click', openHandover);
$('#add-asset').addEventListener('click', openAsset);
document.querySelector('[data-action="new-handover"]').addEventListener('click', openHandover);
$('#asset-search').addEventListener('input', renderAssets);

$('#modal-close').addEventListener('click', closeModal);
$('#modal-cancel').addEventListener('click', closeModal);
$('#modal').addEventListener('close', () => { $('#form-error').textContent = ''; }); // also covers Esc

// Close on backdrop click only if the press AND the click both happened on the backdrop
$('#modal').addEventListener('mousedown', e => { pressStartedOnBackdrop = e.target === $('#modal'); });
$('#modal').addEventListener('click', e => {
    if (e.target === $('#modal') && pressStartedOnBackdrop) closeModal();
    pressStartedOnBackdrop = false;
});

async function runAction(button, url, confirmText, successText) {
    if (!confirm(confirmText)) return;
    button.disabled = true;
    try {
        await api(url, { method: 'PATCH' });
        toast(successText);
        await load();
    } catch (err) {
        toast(err.message);
        button.disabled = false;
    }
}

$('#handover-list').addEventListener('click', e => {
    const approve = e.target.closest('[data-approve]');
    if (approve) {
        return runAction(
            approve,
            `/api/handovers/${approve.dataset.approve}/approve`,
            'Are you sure you want to approve this handover?',
            'Handover approved and asset holder updated.'
        );
    }
    const reject = e.target.closest('[data-reject]');
    if (reject) {
        return runAction(
            reject,
            `/api/handovers/${reject.dataset.reject}/reject`,
            'Reject this handover request?',
            'Handover request rejected.'
        );
    }
});

$('#asset-list').addEventListener('click', e => {
    const button = e.target.closest('[data-return]');
    if (!button) return;
    runAction(
        button,
        `/api/assets/${button.dataset.return}/return`,
        'Mark this asset as returned to the store?',
        'Asset returned to the store.'
    );
});

$('#modal-form').addEventListener('submit', async e => {
    e.preventDefault();

    const form = e.currentTarget;
    if (!form.reportValidity()) return;

    const submitButton = $('#submit-form');
    const originalText = submitButton.textContent;
    submitButton.disabled = true;
    submitButton.textContent = 'Saving...';
    $('#form-error').textContent = '';

    const type = form.dataset.type;

    try {
        await api(type === 'asset' ? '/api/assets' : '/api/handovers', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(Object.fromEntries(new FormData(form)))
        });

        closeModal();
        toast(type === 'asset' ? 'Asset added to the register.' : 'Request sent for approval.');
        await load();
    } catch (err) {
        $('#form-error').textContent = err.message;
    } finally {
        submitButton.disabled = false;
        submitButton.textContent = originalText;
    }
});

/* ---------- start ---------- */

setView(location.hash.slice(1), { updateHash: false });
load().catch(err => toast(`Could not load data: ${err.message}`));

setInterval(() => { if (!document.hidden) refresh(); }, 8000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
