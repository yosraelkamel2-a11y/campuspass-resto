(() => {
    const state = { lastCardId: "", lastRequestId: "", managerSubscribed: true };
    const history = { cards: [], sales: [], balance: [], turnstiles: [] };
    const recentActivity = [];

    function pushHistory(arr, val) {
        arr.push(Number(val) || 0);
        if (arr.length > 20) arr.shift();
    }

    function renderSparkline(svgId, values, color) {
        const svg = document.getElementById(svgId);
        if (!svg) return;
        const hasNonZero = values.some(v => v > 0);
        if (values.length < 2 || !hasNonZero) {
            svg.innerHTML = `<line x1="2" y1="20" x2="118" y2="20" stroke="rgba(148,163,184,0.35)" stroke-width="1.8" stroke-linecap="round"/>`;
            return;
        }
        const min = Math.min(...values);
        const max = Math.max(...values);
        const span = max - min;
        const stepX = 116 / (values.length - 1);
        const pts = values.map((v, i) => {
            const x = 2 + i * stepX;
            const y = span === 0 ? 13 : (22 - ((v - min) / span) * 18);
            return `${x.toFixed(1)},${y.toFixed(1)}`;
        });
        svg.innerHTML = `<polyline points="${pts.join(" ")}" fill="none" stroke="${color}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>`;
    }

    // Navigation par onglets (sidebar)
    document.querySelectorAll(".tab").forEach(btn => {
        btn.addEventListener("click", () => {
            document.querySelectorAll(".tab").forEach(t => {
                t.classList.remove("active");
                t.setAttribute("aria-selected", "false");
            });
            document.querySelectorAll(".panel").forEach(p => p.classList.remove("active"));
            btn.classList.add("active");
            btn.setAttribute("aria-selected", "true");
            document.getElementById("tab-" + btn.dataset.tab).classList.add("active");
        });
    });

    async function api(url, method = "GET", body = null) {
        const opts = { method, headers: {} };
        if (body !== null) {
            opts.headers["Content-Type"] = "application/json";
            opts.body = JSON.stringify(body);
        }
        const res = await fetch(url, opts);
        const data = await res.json();
        return { ok: res.ok, status: res.status, data };
    }

    function setResult(id, text, isOk) {
        const el = document.getElementById(id);
        el.textContent = text;
        el.className = "result-box " + (isOk ? "ok" : "err");
    }

    function mapLogLevel(evt) {
        const lvl = (evt.level || "INFO").toUpperCase();
        if (lvl === "WARN" || lvl === "ERR") return lvl;
        const msg = (evt.message || "").toUpperCase();
        if (msg.includes("OK") || msg.includes("CREEE") || msg.includes("ACHETE") || msg.includes("PUBLIE")) {
            return "SUCCESS";
        }
        return "INFO";
    }

    function createLogElement(evt) {
        const cls = mapLogLevel(evt);
        const line = document.createElement("div");
        line.className = "log-line " + cls;

        const ts = document.createElement("span");
        ts.className = "log-ts";
        ts.textContent = (evt.timestamp || "").split(" ")[1] || evt.timestamp || "";

        const badge = document.createElement("span");
        badge.className = "log-badge";
        badge.textContent = evt.category || "SYS";

        const msg = document.createElement("span");
        msg.className = "log-msg";
        msg.textContent = evt.message || "";

        line.append(ts, badge, msg);
        return line;
    }

    function appendLog(evt) {
        const box = document.getElementById("live-logs");
        box.prepend(createLogElement(evt));
        while (box.children.length > 150) {
            box.removeChild(box.lastChild);
        }
    }

    function renderTurnstiles(list, targetId) {
        const el = document.getElementById(targetId);
        if (!el) return;
        if (!list || list.length === 0) {
            el.innerHTML = '<span class="muted">Aucun tourniquet UDP détecté pour le moment.</span>';
            return;
        }
        el.innerHTML = list.map(t =>
            `<span class="turn-pill ${t.online ? "online" : "offline"}"><span class="turn-dot"></span>${t.id} &middot; ${t.online ? "ONLINE" : "OFFLINE"} (${Math.round(t.ageMs / 1000)}s)</span>`
        ).join("");
    }

    function renderTurnstileGates(list) {
        const el = document.getElementById("tourn-gates-grid");
        if (!el) return;
        const items = (list && list.length > 0) ? list : [
            { id: "T1", online: false, ageMs: 0 },
            { id: "T2", online: false, ageMs: 0 }
        ];
        el.innerHTML = items.map(t => `
            <div class="gate-card ${t.online ? "online" : "offline"}">
                <div style="font-weight:700;">Tourniquet ${t.id}</div>
                <svg class="gate-svg" viewBox="0 0 64 64" fill="none">
                    <rect x="10" y="16" width="14" height="38" rx="3" fill="#1E293B" stroke="#64748B" stroke-width="2"/>
                    <rect x="40" y="16" width="14" height="38" rx="3" fill="#1E293B" stroke="#64748B" stroke-width="2"/>
                    <circle cx="17" cy="24" r="3.5" fill="${t.online ? "#10B981" : "#F43F5E"}"/>
                    <circle cx="47" cy="24" r="3.5" fill="${t.online ? "#10B981" : "#F43F5E"}"/>
                    <line x1="24" y1="30" x2="40" y2="30" stroke="${t.online ? "#22D3EE" : "#94A3B8"}" stroke-width="3" stroke-linecap="round"/>
                    <line x1="24" y1="38" x2="36" y2="48" stroke="#64748B" stroke-width="2.5" stroke-linecap="round"/>
                </svg>
                <div class="gate-status-btn">${t.online ? "En ligne · Accès autorisé" : "Hors ligne / En attente"}</div>
            </div>
        `).join("");
    }

    const CUTLERY_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 2v7c0 1.1.9 2 2 2h4a2 2 0 0 0 2-2V2"/><path d="M7 2v20"/><path d="M21 15V2a5 5 0 0 0-5 5v6c0 1.1.9 2 2 2h3Zm0 0v7"/></svg>`;

    function renderMenuHtml(menu) {
        if (!menu) return "Aucun menu publié pour l'instant.";
        return `
            <div class="menu-hero">
                <div class="menu-thumb">
                    <img src="/img/plat.jpg" alt="${menu.platPrincipal}" onerror="this.parentElement.innerHTML='${CUTLERY_SVG.replace(/'/g, "\\'")}'">
                </div>
                <div style="flex:1;min-width:0;">
                    <div style="display:flex;justify-content:space-between;align-items:center;gap:.4rem;flex-wrap:wrap;">
                        <strong>${menu.platPrincipal}</strong>
                        <span class="mini-tag">${menu.dateJour}</span>
                    </div>
                    <div class="muted" style="font-size:0.78rem;margin-top:0.2rem;">Publié à ${menu.horodatagePublication}</div>
                </div>
            </div>
            <div class="menu-courses">
                <div class="menu-course"><small>Entrée</small><strong>${menu.entree}</strong></div>
                <div class="menu-course"><small>Plat principal</small><strong>${menu.platPrincipal}</strong></div>
                <div class="menu-course"><small>Dessert</small><strong>${menu.dessert}</strong></div>
            </div>
        `;
    }

    function activityMeta(evt) {
        const cat = (evt.category || "").toUpperCase();
        const msg = (evt.message || "").toUpperCase();
        if (evt.level === "WARN" || cat.includes("SOLDE_FAIBLE") || cat.includes("HORS_LIGNE")) {
            return { cls: "warn", svg: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>` };
        }
        if (cat.includes("MENU") || msg.includes("MENU")) {
            return { cls: "menu", svg: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 2v7c0 1.1.9 2 2 2h4a2 2 0 0 0 2-2V2"/><path d="M7 2v20"/></svg>` };
        }
        if (cat.includes("TCP") || msg.includes("PASSAGE")) {
            return { cls: "tcp", svg: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>` };
        }
        if (msg.includes("RECHARGE") || msg.includes("CREEE")) {
            return { cls: "recharge", svg: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="5" width="20" height="14" rx="2"/><line x1="2" y1="10" x2="22" y2="10"/></svg>` };
        }
        return { cls: "buy", svg: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="20 6 9 17 4 12"/></svg>` };
    }

    function renderRecentActivity(events) {
        const box = document.getElementById("recent-activity-list");
        if (!box) return;
        const list = (events || []).slice(-6).reverse();
        if (list.length === 0) {
            box.innerHTML = '<div class="muted">Aucune activité récente.</div>';
            return;
        }
        box.innerHTML = list.map(evt => {
            const meta = activityMeta(evt);
            const time = ((evt.timestamp || "").split(" ")[1] || evt.timestamp || "").slice(0, 8);
            return `
                <div class="activity-item">
                    <span class="activity-icon ${meta.cls}">${meta.svg}</span>
                    <div class="activity-body"><div class="activity-text" title="${evt.message}">${evt.message}</div></div>
                    <span class="activity-time">${time}</span>
                </div>
            `;
        }).join("");
    }

    function updateVirtualStudentCard(name, id, balanceDt, bought, lmax, avail, lowAlert) {
        document.getElementById("virt-card-name").textContent = name || "Étudiant";
        document.getElementById("virt-card-id").textContent = "ID : " + (id || "—");
        document.getElementById("virt-card-balance").textContent = Number(balanceDt).toFixed(3) + " DT";
        document.getElementById("virt-card-meta").textContent = `Tickets aujourd'hui : ${bought}/${lmax} · Dispo : ${avail}`;
        const banner = document.getElementById("etu-low-balance-banner");
        if (lowAlert) {
            banner.classList.remove("hidden");
        } else {
            banner.classList.add("hidden");
        }
    }

    async function refreshState() {
        try {
            const { data } = await api("/api/state");
            const cfg = data.config;
            state.managerSubscribed = data.managerSubscribed;

            document.getElementById("config-badges").innerHTML = `
                <span class="badge ok">G0${cfg.binomeN} (${cfg.variant})</span>
                <span class="badge">Lmax=${cfg.lmax}</span>
                <span class="badge">S=${cfg.seuilAlerteDt.toFixed(3)} DT</span>
                <span class="badge">Ports ${cfg.tcpPort}–${cfg.grpcPort}</span>
            `;

            const totalBalance = (data.cartes || []).reduce((acc, c) => acc + Number(c.soldeDt || 0), 0);
            const onlineTurnstiles = (data.turnstiles || []).filter(t => t.online).length;
            document.getElementById("kpi-cards").textContent = data.cartes.length;
            document.getElementById("kpi-sales").textContent = data.ventes.length;
            document.getElementById("kpi-total-balance").textContent = totalBalance.toFixed(3) + " DT";
            document.getElementById("kpi-turnstiles").textContent = `${onlineTurnstiles} / ${(data.turnstiles || []).length}`;

            pushHistory(history.cards, data.cartes.length);
            pushHistory(history.sales, data.ventes.length);
            pushHistory(history.balance, totalBalance);
            pushHistory(history.turnstiles, onlineTurnstiles);
            renderSparkline("spark-cards", history.cards, "#4F8CFF");
            renderSparkline("spark-sales", history.sales, "#8B5CF6");
            renderSparkline("spark-balance", history.balance, "#10B981");
            renderSparkline("spark-turnstiles", history.turnstiles, "#22D3EE");
            document.getElementById("sys-variant-tag").textContent = `Binôme G0${cfg.binomeN} · ${cfg.variant}`;
            document.getElementById("sys-ports-summary").textContent = `TCP ${cfg.tcpPort} · UDP ${cfg.udpPort} · RMI ${cfg.rmiPort} · gRPC ${cfg.grpcPort}`;

            document.getElementById("params-grid").innerHTML = `
                <div class="kv-item"><div class="k">Binôme / Variante</div><div class="v">n=${cfg.binomeN} (${cfg.variant})</div></div>
                <div class="kv-item"><div class="k">Plafond Lmax</div><div class="v">${cfg.lmax} tickets/j</div></div>
                <div class="kv-item"><div class="k">Seuil S / Prix</div><div class="v">${cfg.seuilAlerteDt.toFixed(3)} / ${cfg.prixTicketDt.toFixed(3)}</div></div>
                <div class="kv-item"><div class="k">Délai simulé</div><div class="v">${cfg.simulatedDelayMs} ms</div></div>
            `;

            document.getElementById("lan-urls").innerHTML = data.lanUrls.length
                ? `Accès mobile (Wi-Fi) :<br>${data.lanUrls.map(u => `<code>${u}</code>`).join(" ")}`
                : "";

            const menuHtml = renderMenuHtml(data.menu);
            document.getElementById("overview-menu").innerHTML = menuHtml;
            document.getElementById("etu-menu-box").innerHTML = menuHtml;

            renderTurnstiles(data.turnstiles, "overview-turnstiles");
            renderTurnstiles(data.turnstiles, "tourn-status-list");
            renderTurnstileGates(data.turnstiles);

            document.getElementById("cards-count").textContent = data.cartes.length;
            document.getElementById("overview-cards-body").innerHTML = data.cartes.slice(0, 50).map(c =>
                `<tr><td><strong>${c.idCarte}</strong></td><td>${c.nomEtudiant}</td><td>${c.soldeDt.toFixed(3)} DT</td><td>${c.ticketsAchetesJour}</td><td>${c.ticketsDisponibles}</td></tr>`
            ).join("");

            document.getElementById("sales-count").textContent = data.ventes.length;
            document.getElementById("overview-sales-body").innerHTML = data.ventes.slice(-30).reverse().map(v =>
                `<tr><td><strong>${v.idVente}</strong></td><td>${v.idCarte}</td><td>${v.montantDt.toFixed(3)}</td><td>${v.soldeApresDt.toFixed(3)}</td><td>${v.horodatage.split(" ")[1] || v.horodatage}</td></tr>`
            ).join("");

            const alertsBox = document.getElementById("gest-alerts-box");
            alertsBox.innerHTML = (data.managerAlerts || []).map(a =>
                `<div class="log-line WARN"><span class="log-badge">RMI</span><span class="log-msg">${a}</span></div>`
            ).join("") || '<span class="muted">Aucune alerte reçue.</span>';
            document.getElementById("btn-toggle-alertes").textContent = state.managerSubscribed ? "Se désabonner" : "Se réabonner";

            const logBox = document.getElementById("live-logs");
            if (logBox.children.length === 0 && data.events) {
                [...data.events].reverse().forEach(evt => logBox.appendChild(createLogElement(evt)));
            }
            if (recentActivity.length === 0 && data.events) {
                data.events.slice(-10).forEach(e => recentActivity.push(e));
            }
            renderRecentActivity(recentActivity);
        } catch (err) {
            console.error(err);
        }
    }

    // SSE temps reel
    function connectSse() {
        const pill = document.getElementById("sse-status");
        const es = new EventSource("/api/events");
        es.onopen = () => {
            pill.innerHTML = '<span class="pulse-dot"></span>Connexion en direct';
            pill.className = "sse-pill live";
        };
        es.onmessage = e => {
            try {
                const evt = JSON.parse(e.data);
                appendLog(evt);
                recentActivity.push(evt);
                if (recentActivity.length > 20) recentActivity.shift();
                renderRecentActivity(recentActivity);
                refreshState();
            } catch (_) {}
        };
        es.onerror = () => {
            pill.innerHTML = '<span class="pulse-dot"></span>Reconnexion SSE...';
            pill.className = "sse-pill";
        };
    }

    // Etudiant (gRPC)
    document.getElementById("form-solde").addEventListener("submit", async e => {
        e.preventDefault();
        const idCarte = document.getElementById("etu-solde-id").value.trim();
        const r = await api("/api/etudiant/solde", "POST", { idCarte });
        if (r.ok) {
            const d = r.data;
            updateVirtualStudentCard(d.nomEtudiant, d.idCarte, d.soldeDt, d.ticketsAchetesJour, d.lmax, d.ticketsDisponibles, d.alerteSoldeFaible);
            setResult("etu-solde-result",
                `Carte ${d.idCarte} (${d.nomEtudiant}) | Solde: ${d.soldeDt.toFixed(3)} DT | Achetés: ${d.ticketsAchetesJour}/${d.lmax} | Dispo: ${d.ticketsDisponibles}${d.alerteSoldeFaible ? " [ALERTE SOLDE < S]" : ""}`, true);
        } else {
            setResult("etu-solde-result", `${r.data.grpcCode || "ERR"}: ${r.data.error}`, false);
        }
    });

    document.getElementById("btn-test-deadline").addEventListener("click", async () => {
        const idCarte = document.getElementById("etu-solde-id").value.trim() || "C001";
        const r = await api("/api/etudiant/solde", "POST", { idCarte, deadlineMs: 50 });
        setResult("etu-solde-result", r.ok ? `Réponse < 50ms` : `${r.data.grpcCode}: ${r.data.error}`, r.ok);
    });

    document.getElementById("btn-test-notfound").addEventListener("click", async () => {
        const r = await api("/api/etudiant/solde", "POST", { idCarte: "CARTE_INCONNUE_999" });
        setResult("etu-solde-result", `${r.data.grpcCode}: ${r.data.error}`, false);
    });

    document.getElementById("btn-new-uuid").addEventListener("click", () => {
        document.getElementById("etu-request-id").value = crypto.randomUUID ? crypto.randomUUID() : "";
    });

    async function doAcheter(idCarte, requestId) {
        const r = await api("/api/etudiant/acheter", "POST", { idCarte, requestId });
        if (r.ok) {
            const d = r.data;
            state.lastCardId = d.idCarte;
            state.lastRequestId = d.requestId;
            document.getElementById("etu-request-id").value = d.requestId;
            updateVirtualStudentCard("Étudiant", d.idCarte, d.soldeApresDt, d.ticketsAchetesJour, d.lmax, d.ticketsDisponibles, d.alerteSoldeFaible);
            setResult("etu-achat-result",
                `${d.message}\nvente=${d.idVente} | req=${d.requestId}\ntickets=${d.ticketsAchetesJour}/${d.lmax} | dispo=${d.ticketsDisponibles} | dejaTraite=${d.dejaTraite}${d.alerteSoldeFaible ? " [ALERTE SOLDE FAIBLE]" : ""}`, true);
            refreshState();
        } else {
            setResult("etu-achat-result", `${r.data.grpcCode || "ERR"}: ${r.data.error}`, false);
        }
    }

    document.getElementById("form-acheter").addEventListener("submit", async e => {
        e.preventDefault();
        const idCarte = document.getElementById("etu-achat-id").value.trim();
        const reqId = document.getElementById("etu-request-id").value.trim();
        await doAcheter(idCarte, reqId);
    });

    document.getElementById("btn-replay-uuid").addEventListener("click", async () => {
        if (!state.lastRequestId) {
            setResult("etu-achat-result", "Aucun achat précédent à rejouer.", false);
            return;
        }
        await doAcheter(state.lastCardId, state.lastRequestId);
    });

    // Gestionnaire (RMI)
    document.getElementById("form-creer-carte").addEventListener("submit", async e => {
        e.preventDefault();
        const r = await api("/api/gestionnaire/carte", "POST", {
            idCarte: document.getElementById("gest-new-id").value.trim(),
            nomEtudiant: document.getElementById("gest-new-nom").value.trim(),
            soldeInitialDt: document.getElementById("gest-new-solde").value
        });
        setResult("gest-carte-result", r.ok
            ? `Carte créée : ${r.data.idCarte} (${r.data.nomEtudiant}) = ${r.data.soldeDt.toFixed(3)} DT`
            : r.data.error, r.ok);
        refreshState();
    });

    document.getElementById("form-recharger").addEventListener("submit", async e => {
        e.preventDefault();
        const r = await api("/api/gestionnaire/recharger", "POST", {
            idCarte: document.getElementById("gest-rech-id").value.trim(),
            montantDt: document.getElementById("gest-rech-montant").value
        });
        setResult("gest-carte-result", r.ok
            ? `Rechargée : ${r.data.idCarte} -> ${r.data.soldeDt.toFixed(3)} DT`
            : r.data.error, r.ok);
        refreshState();
    });

    document.getElementById("form-menu").addEventListener("submit", async e => {
        e.preventDefault();
        const r = await api("/api/gestionnaire/menu", "POST", {
            entree: document.getElementById("gest-entree").value.trim(),
            platPrincipal: document.getElementById("gest-plat").value.trim(),
            dessert: document.getElementById("gest-dessert").value.trim()
        });
        setResult("gest-menu-result", r.ok
            ? `Menu publié (${r.data.horodatagePublication}) : ${r.data.entree} / ${r.data.platPrincipal} / ${r.data.dessert}`
            : r.data.error, r.ok);
        refreshState();
    });

    document.getElementById("btn-toggle-alertes").addEventListener("click", async () => {
        const r = await api("/api/gestionnaire/alertes", "POST", { subscribe: !state.managerSubscribed });
        if (r.ok) refreshState();
    });

    // Tourniquet (TCP)
    async function sendTourniquet(payload) {
        const r = await api("/api/tourniquet/passage", "POST", payload);
        if (r.ok) {
            setResult("tourn-result", `Envoyé (TCP) : ${r.data.sent}\nRéponse      : ${r.data.response}`, r.data.ok);
            refreshState();
        } else {
            setResult("tourn-result", r.data.error, false);
        }
    }

    document.getElementById("form-tourniquet").addEventListener("submit", async e => {
        e.preventDefault();
        await sendTourniquet({
            idCarte: document.getElementById("tourn-carte").value.trim(),
            command: document.getElementById("tourn-raw").value.trim()
        });
    });

    document.getElementById("btn-tourn-invalid").addEventListener("click", async () => {
        await sendTourniquet({ command: "PING" });
    });

    // Load Test D4
    document.getElementById("btn-run-loadtest").addEventListener("click", async btn => {
        const b = btn.currentTarget;
        const bar = document.getElementById("d4-progress-bar");
        const gaugeCircle = document.getElementById("d4-gauge-circle");
        const gaugeVal = document.getElementById("d4-gauge-val");

        b.disabled = true;
        bar.style.width = "65%";
        const labelSpan = b.querySelector("span");
        if (labelSpan) labelSpan.textContent = "Exécution des 500 clients en cours...";
        try {
            const r = await api("/api/loadtest", "POST", {});
            if (r.ok) {
                const d = r.data;
                bar.style.width = "100%";
                const pct = d.totalRequests > 0 ? Math.round(((d.totalRequests - d.errors) / d.totalRequests) * 100) : 100;
                const circumference = 314.16;
                gaugeCircle.style.strokeDashoffset = (circumference * (1 - pct / 100)).toFixed(2);
                gaugeCircle.style.stroke = d.consistencyOk ? "#10B981" : "#F43F5E";
                gaugeVal.textContent = pct + "%";

                document.getElementById("loadtest-metrics").innerHTML = `
                    <div class="kv-item"><div class="k">Total requêtes</div><div class="v">${d.totalRequests}</div></div>
                    <div class="kv-item"><div class="k">Achats réussis</div><div class="v">${d.succeeded}</div></div>
                    <div class="kv-item"><div class="k">Rejets quota (Lmax)</div><div class="v">${d.rejected}</div></div>
                    <div class="kv-item"><div class="k">Rejeux filtrés (A5)</div><div class="v">${d.deduplicatedReplays}</div></div>
                    <div class="kv-item"><div class="k">Débit</div><div class="v">${d.throughputReqPerSec} req/s</div></div>
                    <div class="kv-item"><div class="k">Latence moy / p95</div><div class="v">${d.avgLatencyMs} / ${d.p95LatencyMs} ms</div></div>
                    <div class="kv-item"><div class="k">Durée totale</div><div class="v">${d.durationMs} ms</div></div>
                    <div class="kv-item"><div class="k">Erreurs transport</div><div class="v">${d.errors}</div></div>
                `;
                setResult("loadtest-consistency",
                    `Cohérence comptable : ${d.consistencyOk ? "OK" : "ÉCHEC"}\n${d.consistencyDetails}`,
                    d.consistencyOk);
                refreshState();
            } else {
                bar.style.width = "0%";
                setResult("loadtest-consistency", r.data.error, false);
            }
        } finally {
            b.disabled = false;
            if (labelSpan) labelSpan.textContent = "Lancer 500 clients virtuels";
        }
    });

    refreshState();
    connectSse();
    setInterval(refreshState, 3000);
})();
