/**
 * Master Control Panel — logique UI (heure serveur MT5 via URL).
 */
(function () {
    // 1. Signaler immédiatement à Telegram que l'application est prête à être affichée
    try {
        if (typeof Telegram !== 'undefined' && Telegram.WebApp) {
            Telegram.WebApp.ready();
            Telegram.WebApp.expand();
        }
    } catch (e) {
        console.warn('Telegram WebApp SDK not available:', e);
    }

    function init() {
        // Montants du compte après « # » (jamais envoyés au site) ; anciens boutons : après « ? ».
        const params = new URLSearchParams(window.location.search);
        new URLSearchParams(window.location.hash.slice(1)).forEach((value, key) => {
            if (key !== 'end' && !key.startsWith('tgWebApp')) params.set(key, value);
        });
        const cfg = typeof STRATEGY_CONFIG !== 'undefined' ? STRATEGY_CONFIG : null;
        // Valeurs par défaut = contrat du compte (strategy_config.js), jamais un 10k codé en dur.
        const acct = (cfg && cfg.account) || { capital: 5000, dailyLossPct: 3, trailingMaxLossPct: 5 };
        const num = (key, fallback) => {
            const v = parseFloat(params.get(key));
            return Number.isFinite(v) ? v : fallback;
        };
        // live=0 : le listener n'a pas pu lire MT5, les montants sont des valeurs de repli.
        const hasLiveData = params.has('balance') && params.get('live') !== '0';
        const tier = num('tier', acct.capital);
        const balance = num('balance', tier);
        const equity = num('equity', balance);
        const pnl = num('pnl', 0);
        const profitTarget = num('target', num('ftmo_target', 0));
        const dailyLimit = num('daily_limit', tier * acct.dailyLossPct / 100);
        const totalLimit = num('total_limit', tier * acct.trailingMaxLossPct / 100);
        const lockActive = params.get('lock') === '1';
        const xauSlot = params.get('xau_slot') || 'free';
        const xauDetail = params.get('xau_detail') || '';
        const serverHour = parseInt(params.get('server_hour') || '-1', 10);
        const serverMin = parseInt(params.get('server_min') || '0', 10);
        const tradesParam = params.get('trades') || '';

        const procActive = (v) => v === '1' || v === 'true' || (v && v.includes('\uD83D\uDFE2'));

        const nas = params.get('nas100') || '0';
        const xau = params.get('xauusd') || '0';
        const eur = params.get('eurusd') || '0';
        const gld = params.get('gold') || '0';
        const btc = params.get('btc') || '0';
        const mon = params.get('monitor') || '0';
        const sup = params.get('supervisor') || '0';

        const _el = (id) => document.getElementById(id);
        // Toute valeur venant de l'URL est échappée avant innerHTML (lien forgé = XSS sinon).
        const esc = (v) => String(v).replace(/[&<>"']/g, (c) =>
            ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
        const money = (v) => v.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' $';

        // Le lien du bouton est figé à son envoi : on dit de quand datent les chiffres.
        const note = _el('account-note');
        if (note) {
            const kind = { demo: 'Compte démo', real: 'Compte réel' }[params.get('kind')] || '';
            const stamp = num('v', 0) * 1000;
            const ageMin = stamp ? (Date.now() - stamp) / 60000 : null;
            const when = stamp ? 'chiffres du ' + new Date(stamp).toLocaleString('fr-FR',
                { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
            note.innerText = hasLiveData ? [kind, when].filter(Boolean).join(' · ')
                : 'MT5 n’a pas répondu : montants indisponibles.';
            if (hasLiveData && ageMin !== null && ageMin > 15) {
                note.innerText += ' — anciens. Envoie /start au bot pour les actualiser.';
                note.style.color = 'var(--accent-gold)';
            }
        }
        const btcPaper = params.get('btc_paper') === '1';

        // Stratégies archivées : masquées, sauf si un processus tourne quand même (anomalie visible).
        const activeKeys = new Set((cfg && cfg.activeStrategyKeys) || ['gold', 'btc']);
        const running = { nas100: nas, xauusd: xau, eurusd: eur, gold: gld, btc: btc };
        const isShown = (key) => activeKeys.has(key) || procActive(running[key]);
        document.querySelectorAll('[data-strategy]').forEach((el) => {
            if (!isShown(el.dataset.strategy)) el.setAttribute('data-hidden-archived', '');
        });
        document.querySelectorAll('[data-requires]').forEach((el) => {
            if (!isShown(el.dataset.requires)) el.setAttribute('data-hidden-archived', '');
        });

        if (_el('val-balance')) _el('val-balance').innerText = hasLiveData ? money(balance) : '—';
        if (_el('val-equity')) _el('val-equity').innerText = hasLiveData ? money(equity) : '—';

        const pnlEl = _el('val-pnl');
        if (pnlEl) {
            const pnlFmt = Math.abs(pnl).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
            if (!hasLiveData) {
                pnlEl.innerText = '—';
                pnlEl.className = 'circle-pnl-value';
            } else if (pnl >= 0) {
                pnlEl.innerText = '+' + pnlFmt + ' $';
                pnlEl.className = 'circle-pnl-value pnl-positive';
            } else {
                pnlEl.innerText = '-' + pnlFmt + ' $';
                pnlEl.className = 'circle-pnl-value pnl-negative';
            }
        }

        // Anneau : avec un objectif (challenge) -> progression vers l'objectif ;
        // compte financé sans objectif -> part de la limite de perte du jour consommée.
        const circle = _el('progress-circle');
        const sub = _el('val-pnl-sub');
        if (circle) {
            let percent = 0;
            let label = '';
            if (profitTarget > 0 && pnl >= 0) {
                // L'objectif se compte depuis le départ du compte, pas sur la seule journée.
                percent = (Math.max(0, equity - tier) / profitTarget) * 100;
                label = Math.round(percent) + ' % de l\u2019objectif';
            } else if (pnl < 0 && dailyLimit > 0) {
                // Les robots ferment tout avant la limite du contrat : c'est leur arrêt qui compte.
                const dayStop = num('kill_day', 0) || dailyLimit;
                percent = (Math.abs(pnl) / dayStop) * 100;
                label = Math.round(percent) + ' % de l\u2019arrêt du jour (' + money(dayStop) + ')';
                circle.setAttribute('stroke', percent >= 80 ? 'var(--accent-red)' : 'var(--accent-gold)');
            } else if (dailyLimit > 0) {
                label = 'Limite jour ' + money(dailyLimit);
            }
            percent = Math.min(100, Math.max(0, percent));
            circle.setAttribute('stroke-dashoffset', String(377 - (percent / 100) * 377));
            if (sub) sub.innerText = hasLiveData ? label : 'Données live indisponibles';
        }

        const setDot = (id, active) => {
            const el = _el(id);
            if (el) el.className = active ? 'process-dot dot-green' : 'process-dot dot-red';
        };
        setDot('dot-nas100', procActive(nas));
        setDot('dot-xauusd', procActive(xau));
        setDot('dot-eurusd', procActive(eur));
        setDot('dot-gold', procActive(gld));
        setDot('dot-btc', procActive(btc));
        setDot('dot-monitor', procActive(mon));
        setDot('dot-supervisor', procActive(sup));

        const slotEl = _el('xau-slot-status');
        if (slotEl) {
            if (xauSlot === 'free') {
                slotEl.innerHTML = '<span style="color:var(--accent-green)">Slot libre</span> \u2014 les deux bots or peuvent entrer au prochain signal.';
            } else if (xauSlot === 'xauusd') {
                slotEl.innerHTML = `<span style="color:var(--accent-gold)">Occup\u00e9 par XAUUSD SMC</span>${xauDetail ? ' (' + esc(xauDetail) + ')' : ''}`;
            } else if (xauSlot === 'gold') {
                slotEl.innerHTML = `<span style="color:var(--accent-gold)">Occup\u00e9 par Gold Trend</span>${xauDetail ? ' (' + esc(xauDetail) + ')' : ''}`;
            } else {
                slotEl.innerHTML = '<span style="color:var(--accent-red)">Position or active</span>';
            }
        }

        const riskGrid = _el('risk-ftmo-grid');
        if (cfg && riskGrid) {
            const cell = (label, value) =>
                `<div><span style="color:var(--text-secondary)">${label}</span><br><strong>${value}</strong></div>`;
            const rows = Object.entries(cfg.strategies)
                .filter(([key]) => isShown(key))
                .map(([key, s]) =>
                    `<div><span style="color:var(--text-secondary)">${s.icon} ${s.label}</span><br><strong>${Number(s.riskPercent).toLocaleString('fr-FR')} %</strong> / trade${key === 'btc' && btcPaper ? '<br><span style="color:var(--accent-gold)">Simulation, aucun ordre</span>' : ''}</div>`)
                .join('');
            riskGrid.innerHTML = rows +
                cell('Palier compte', tier.toLocaleString('fr-FR') + ' $') +
                cell('Limite perte jour', `${money(dailyLimit)} (${acct.dailyLossPct} %)`) +
                cell('Limite perte totale', `${money(totalLimit)} (${acct.trailingMaxLossPct} %)`) +
                (params.has('kill_day') ? cell('Arrêt des robots, jour', '-' + money(num('kill_day', 0))) : '') +
                (params.has('kill_total') ? cell('Perte max utilisée', hasLiveData
                    ? `${money(num('total_used', 0))} sur ${money(num('kill_total', 0))}` : '—') : '') +
                (num('cap', 0) > 0 ? cell('Plafond de gain du jour', (params.get('cap_hit') === '1'
                    ? '<span style="color:var(--accent-gold)">ATTEINT</span> ' : `${money(num('gain', 0))} sur `)
                    + money(num('cap', 0))) : '') +
                cell('Verrou de sécurité', params.get('lock_perm') === '1'
                    ? '<span style="color:var(--accent-red)">PERMANENT, à lever sur Telegram</span>'
                    : lockActive ? '<span style="color:var(--accent-red)">ACTIF pour la journée</span>' : 'Inactif');
        }

        function renderHoursFromConfig() {
            if (!cfg) return;
            Object.keys(cfg.strategies).forEach((key) => {
                const s = cfg.strategies[key];
                const wrap = _el('hours-badges-' + key);
                if (wrap) {
                    wrap.innerHTML = '';
                    s.allowedHours.forEach((h) => {
                        const span = document.createElement('span');
                        span.className = 'hour-badge';
                        span.dataset.hour = String(h);
                        span.innerText = String(h).padStart(2, '0') + 'h';
                        wrap.appendChild(span);
                    });
                }
                const toggle = _el('toggle-' + key);
                const titleSpan = toggle && toggle.closest('details') && toggle.closest('details').querySelector('summary > div > span');
                if (titleSpan) titleSpan.innerText = (s.icon ? s.icon + ' ' : '') + s.label;
            });
        }
        renderHoursFromConfig();

        const tradeContainer = _el('trade-history-container');
        if (tradeContainer) {
            let shown = 0;
            if (tradesParam) {
                tradesParam.split(';').forEach((t) => {
                    const parts = t.split('|');
                    if (parts.length < 4) return;
                    const [symbol, rawType, volume, profitStr] = parts.map(esc);
                    const type = rawType === 'BUY' ? 'BUY' : 'SELL';
                    const profit = parseFloat(profitStr);
                    if (!Number.isFinite(profit)) return; // évite « NaN $ »
                    shown += 1;
                    const profitClass = profit >= 0 ? 'metric-value pnl-positive' : 'metric-value pnl-negative';
                    const card = document.createElement('div');
                    card.className = 'process-card';
                    card.style.padding = '10px 12px';
                    card.innerHTML = `
                    <div style="display:flex;align-items:center;gap:10px;">
                        <span class="process-dot ${type === 'BUY' ? 'dot-green' : 'dot-red'}" aria-hidden="true"></span>
                        <div>
                            <div style="font-size:13px;font-weight:700;">${symbol}</div>
                            <div style="font-size:10px;color:var(--text-secondary);">${type} - ${volume} lot</div>
                        </div>
                    </div>
                    <span class="${profitClass}" style="font-size:14px;font-weight:700;">${profit >= 0 ? '+' : ''}${money(profit)}</span>`;
                    tradeContainer.appendChild(card);
                });
            }
            if (!shown) {
                tradeContainer.innerHTML =
                    '<div style="text-align:center;color:var(--text-secondary);font-size:11px;padding:12px;">Aucun trade clos (7 j)</div>';
            }
        }

        // État affiché à l'ouverture : seuls les interrupteurs MODIFIÉS depuis sont envoyés.
        // Renvoyer tout l'état d'un panel périmé (ouvert pendant un redémarrage, vieux
        // bouton) arrêtait ou relançait des bots que l'utilisateur n'avait pas touchés.
        const initialToggleStates = {};
        const bots = [
            { id: 'nas100', active: procActive(nas) },
            { id: 'xauusd', active: procActive(xau) },
            { id: 'eurusd', active: procActive(eur) },
            // Réglage voulu, et non processus en cours : il change dès qu'on appuie sur « Appliquer ».
            { id: 'gold', active: procActive(params.get('gold_on') || gld) },
            { id: 'btc', active: procActive(params.get('btc_on') || btc) },
        ];
        bots.forEach((bot) => {
            const toggle = _el('toggle-' + bot.id);
            const badge = _el('badge-status-' + bot.id);
            initialToggleStates[bot.id] = bot.active;
            if (toggle) {
                toggle.checked = bot.active;
                toggle.addEventListener('change', () => {
                    if (badge) {
                        badge.innerText = toggle.checked ? 'ON' : 'OFF';
                        badge.className = toggle.checked ? 'process-badge active' : 'process-badge inactive';
                    }
                });
            }
            if (badge) {
                badge.innerText = bot.active ? 'ON' : 'OFF';
                badge.className = bot.active ? 'process-badge active' : 'process-badge inactive';
            }
        });

        const btnCancel = _el('btn-cancel');
        if (btnCancel) {
            btnCancel.addEventListener('click', () => {
                try {
                    if (typeof Telegram !== 'undefined' && Telegram.WebApp) {
                        Telegram.WebApp.close();
                    }
                } catch (e) {}
            });
        }

        const navBacktest = _el('nav-backtest');
        if (navBacktest) {
            navBacktest.addEventListener('click', (e) => {
                e.preventDefault();
                window.location.href = 'backtest.html' + window.location.search + window.location.hash;
            });
        }
        const navAnalytics = _el('nav-analytics');
        if (navAnalytics) {
            navAnalytics.addEventListener('click', (e) => {
                e.preventDefault();
                window.location.href = 'analytics.html' + window.location.search + window.location.hash;
            });
        }

        const btnApply = _el('btn-apply');
        if (btnApply) {
            btnApply.addEventListener('click', () => {
                const tg = (typeof Telegram !== 'undefined' && Telegram.WebApp) ? Telegram.WebApp : null;
                // Hors Telegram (platform « unknown ») ou ouvert depuis un bouton inline (query_id
                // présent) : sendData est ignoré sans erreur, l'utilisateur croyait avoir appliqué.
                if (!tg || tg.platform === 'unknown' || (tg.initDataUnsafe && tg.initDataUnsafe.query_id)) {
                    alert('Ouvrez le panel via le bouton clavier « Ouvrir Master Panel » en bas du chat pour appliquer les changements.');
                    return;
                }
                const payload = { action: 'toggle_bots' };
                let changed = 0;
                ['nas100', 'xauusd', 'eurusd', 'gold', 'btc'].forEach((id) => {
                    const toggle = _el('toggle-' + id);
                    if (toggle && toggle.checked !== Boolean(initialToggleStates[id])) {
                        payload[id] = toggle.checked;
                        changed += 1;
                    }
                });
                if (!changed) {
                    alert('Aucun changement à appliquer. Si l\u2019état affiché est ancien, envoie /start au bot puis rouvre le panel.');
                    return;
                }
                try {
                    tg.sendData(JSON.stringify(payload));
                } catch (err) {
                    alert('Ouvrez le panel via le bouton clavier en bas du chat pour appliquer les changements.');
                }
            });
        }

        function highlightServerHour() {
            const clock = _el('server-clock-badge');
            if (serverHour >= 0 && clock) {
                clock.innerText = 'Serveur MT5 ' + String(serverHour).padStart(2, '0') + ':' + String(serverMin).padStart(2, '0');
            }
            const h = serverHour >= 0 ? serverHour : new Date().getUTCHours();
            document.querySelectorAll('.hour-badge').forEach((badge) => {
                const hv = parseInt(badge.dataset.hour, 10);
                const active = hv === h;
                badge.style.background = active ? 'rgba(245, 158, 11, 0.25)' : 'rgba(255, 255, 255, 0.05)';
                badge.style.borderColor = active ? 'var(--accent-gold)' : 'var(--glass-border)';
                badge.style.color = active ? 'var(--accent-gold)' : 'var(--text-secondary)';
                badge.style.fontWeight = active ? '700' : '500';
                if (active) {
                    const det = badge.closest('details');
                    if (det) det.open = true;
                }
            });
        }
        highlightServerHour();
    }

    // 2. Exécution sécurisée de l'initialisation de l'UI
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
