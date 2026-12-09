(() => {
    const state = { lastCardId: "", lastRequestId: "", managerSubscribed: true };

    // Navigation par onglets
    document.querySelectorAll(".tab").forEach(btn => {
        btn.addEventListener("click", () => {
            document.querySelectorAll(".tab").forEach(t => t.classList.remove("active"));
            document.querySelectorAll(".panel").forEach(p => p.classList.remove("active"));
            btn.classList.add("active");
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

    function appendLog(evt) {
        const box = document.getElementById("live-logs");
        const line = document.createElement("div");
        line.className = "log-line " + evt.level;
        line.textContent = `[${evt.timestamp}] [${evt.category}] ${evt.message}`;
        box.prepend(line);
        while (box.children.length > 150) {
            box.removeChild(box.lastChild);
        }
    }

    function renderTurnstiles(list, targetId) {
        const el = document.getElementById(targetId);
        if (!list || list.length === 0) {
            el.innerHTML = '<span class="muted">Aucun tourniquet UDP détecté pour le moment.</span>';
            return;
        }
        el.innerHTML = list.map(t =>
            `<span class="turn-pill ${t.online ? "online" : "offline"}">${t.id} · ${t.online ? "EN LIGNE" : "HORS LIGNE"} (${Math.round(t.ageMs / 1000)}s)</span>`
        ).join("");
    }

    async function refreshState() {
        try {
            const { data } = await api("/api/state");
            const cfg = data.config;
            state.managerSubscribed = data.managerSubscribed;

            document.getElementById("config-badges").innerHTML = `
                <span class="badge ok">Binôme G0${cfg.binomeN} (${cfg.variant})</span>
                <span class="badge">Lmax=${cfg.lmax}</span>
                <span class="badge">S=${cfg.seuilAlerteDt.toFixed(3)} DT</span>
                <span class="badge">Ports ${cfg.tcpPort}–${cfg.grpcPort}</span>
            `;

            document.getElementById("params-grid").innerHTML = `
                <div class="kv-item"><div class="k">Binôme / Variante</div><div class="v">n=${cfg.binomeN} (${cfg.variant})</div></div>
                <div class="kv-item"><div class="k">Plafond Lmax</div><div class="v">${cfg.lmax} tickets/jour</div></div>
                <div class="kv-item"><div class="k">Seuil S / Prix</div><div class="v">${cfg.seuilAlerteDt.toFixed(3)} / ${cfg.prixTicketDt.toFixed(3)} DT</div></div>
                <div class="kv-item"><div class="k">TCP / UDP</div><div class="v">${cfg.tcpPort} / ${cfg.udpPort}</div></div>
                <div class="kv-item"><div class="k">RMI / gRPC</div><div class="v">${cfg.rmiPort} / ${cfg.grpcPort}</div></div>
                <div class="kv-item"><div class="k">Délai simulé</div><div class="v">${cfg.simulatedDelayMs} ms</div></div>
            `;

            document.getElementById("lan-urls").innerHTML = data.lanUrls.length
                ? `Accès mobile (même Wi-Fi) : ${data.lanUrls.map(u => `<code>${u}</code>`).join(" · ")}`
                : "";

            const menuHtml = data.menu
                ? `<strong>${data.menu.dateJour}</strong> — Entrée : ${data.menu.entree} | Plat : ${data.menu.platPrincipal} | Dessert : ${data.menu.dessert} <span class="muted">(${data.menu.horodatagePublication})</span>`
                : "Aucun menu publié pour l'instant.";
            document.getElementById("overview-menu").innerHTML = menuHtml;
            document.getElementById("etu-menu-box").innerHTML = menuHtml;

            renderTurnstiles(data.turnstiles, "overview-turnstiles");
            renderTurnstiles(data.turnstiles, "tourn-status-list");

            document.getElementById("cards-count").textContent = data.cartes.length;
            document.getElementById("overview-cards-body").innerHTML = data.cartes.slice(0, 50).map(c =>
                `<tr><td>${c.idCarte}</td><td>${c.nomEtudiant}</td><td>${c.soldeDt.toFixed(3)} DT</td><td>${c.ticketsAchetesJour}</td><td>${c.ticketsDisponibles}</td></tr>`
            ).join("");

            document.getElementById("sales-count").textContent = data.ventes.length;
            document.getElementById("overview-sales-body").innerHTML = data.ventes.slice(-30).reverse().map(v =>
                `<tr><td>${v.idVente}</td><td>${v.idCarte}</td><td>${v.montantDt.toFixed(3)}</td><td>${v.soldeApresDt.toFixed(3)}</td><td>${v.horodatage.split(" ")[1] || v.horodatage}</td></tr>`
            ).join("");

            const alertsBox = document.getElementById("gest-alerts-box");
            alertsBox.innerHTML = (data.managerAlerts || []).map(a => `<div class="log-line WARN">${a}</div>`).join("") || '<span class="muted">Aucune alerte reçue.</span>';
            document.getElementById("btn-toggle-alertes").textContent = state.managerSubscribed ? "Se désabonner" : "Se réabonner";

            const logBox = document.getElementById("live-logs");
            if (logBox.children.length === 0 && data.events) {
                [...data.events].reverse().forEach(evt => {
                    const line = document.createElement("div");
                    line.className = "log-line " + evt.level;
                    line.textContent = `[${evt.timestamp}] [${evt.category}] ${evt.message}`;
                    logBox.appendChild(line);
                });
            }
        } catch (err) {
            console.error(err);
        }
    }

    // SSE temps reel
    function connectSse() {
        const pill = document.getElementById("sse-status");
        const es = new EventSource("/api/events");
        es.onopen = () => { pill.textContent = "Connecté (temps réel)"; pill.className = "sse-pill live"; };
        es.onmessage = e => {
            try {
                appendLog(JSON.parse(e.data));
                refreshState();
            } catch (_) {}
        };
        es.onerror = () => { pill.textContent = "Reconnexion SSE..."; pill.className = "sse-pill"; };
    }

    // Etudiant (gRPC)
    document.getElementById("form-solde").addEventListener("submit", async e => {
        e.preventDefault();
        const idCarte = document.getElementById("etu-solde-id").value.trim();
        const r = await api("/api/etudiant/solde", "POST", { idCarte });
        if (r.ok) {
            const d = r.data;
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
        b.disabled = true;
        b.textContent = "Exécution des 500 clients en cours...";
        try {
            const r = await api("/api/loadtest", "POST", {});
            if (r.ok) {
                const d = r.data;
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
                setResult("loadtest-consistency", r.data.error, false);
            }
        } finally {
            b.disabled = false;
            b.textContent = "Lancer 500 clients virtuels";
        }
    });

    refreshState();
    connectSse();
    setInterval(refreshState, 3000);
})();
