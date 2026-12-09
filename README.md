# RestoU Connect — Restaurant Universitaire Connecté (Variante V1)

Projet de TP **Applications Réparties** — Faculté des Sciences et Techniques de Sidi Bouzid (FST Sidi Bouzid, 2026–2027).  
**Binôme :** Yosra Elkamel & Mays Alibi

---

## 1. Paramètres du binôme et configuration (`A8`)

> **Note importante :** Le numéro de binôme n'était pas précisé dans l'espace de travail ; la valeur par défaut est configurée à **`n = 1`**.  
> Si votre numéro officiel est différent, modifiez uniquement `binome.n` dans [config.properties](commun/src/main/resources/config.properties) (ou passez `-Drestou.n=<n>` / la variable d'environnement `RESTOU_N=<n>`). Tous les paramètres ci-dessous sont recalculés automatiquement par `AppConfig` :

| Paramètre | Formule | Valeur pour `n = 1` |
|---|---|---|
| Variante | Impairs → **V1**, Pairs → V2 | **V1** |
| Plafond journalier `Lmax` | `1 + (n mod 3)` | **2 tickets / jour** |
| Seuil d'alerte `S` | `1 + (n mod 4)` DT | **2.000 DT** |
| Prix d'un ticket | Fixe | **0.200 DT** (200 millimes) |
| Port TCP (Tourniquets) | `P = 20000 + 10 × n` | **20010** |
| Port UDP (Heartbeats) | `P + 1` | **20011** |
| Port RMI (Gestionnaire) | `P + 2` | **20012** |
| Port gRPC (Étudiant) | `P + 3` | **20013** |

---

## 2. Architecture multi-module Maven (`A8`)

```text
restou-connect/
├── pom.xml                  # Parent Maven (Java 21, gRPC 1.68.1, Protobuf 3.25.5, JUnit 5)
├── commun/                  # DTOs Serializable, exceptions métier, AppConfig, codec CSV, RMI, restou.proto
├── serveur/                 # Cœur métier thread-safe + serveurs TCP, UDP, RMI et gRPC
├── etudiant/                # Client Étudiant gRPC (ConsulterSolde, AcheterTicket, SuivreMenus)
├── gestionnaire/            # Client Gestionnaire RMI (CRUD cartes, menu, ventes, callbacks d'alerte)
├── tourniquet/              # Simulateur de tourniquet (TCP texte + UDP heartbeat 2s)
├── README.md                # Documentation complète et scénario de démo
└── ia.md                    # Transparence sur l'utilisation de l'IA
```

### Schéma des protocoles (Variante V1)

```text
  [Tourniquet T1/T2] ── TCP texte UTF-8 (port 20010) ──▶ [Serveur Central]
                     ── UDP HEARTBEAT;id / 2s (20011) ─▶ [  RestoUCore   ]
                                                              ▲    ▲
  [Gestionnaire]     ◀─ RMI + Callbacks (port 20012) ─────────┘    │
  [Étudiant]         ◀─ gRPC + Stream (port 20013) ────────────────┘
```

---

## 3. Protocoles & Choix techniques (`A1`–`A8`)

- **A1 (TCP Tourniquet)** : Protocole texte UTF-8 délimité par `\n` sur `ServerSocket(20010)` :
  - Requête : `PASSAGE <idCarte>`
  - Réponse : `OK <idCarte> TICKETS_RESTANTS=<k>` ou `ERR <MOTIF>` (`CARTE_INCONNUE`, `AUCUN_TICKET_DISPONIBLE`, `COMMANDE_INVALIDE`)
  - Fin de flux (`readLine() == null`) et commandes malformées gérées sans exception ni blocage.
- **A2 (UDP Heartbeat)** : Le tourniquet envoie `HEARTBEAT;<id>` toutes les `2000 ms` vers le port `20011`. Le serveur utilise `DatagramSocket.setSoTimeout(1000)` pour ne jamais bloquer sur `receive()`, déclare un tourniquet hors ligne après `6000 ms` sans signal et pousse une alerte RMI `TOURNIQUET_HORS_LIGNE`.
- **A3 (Concurrence)** : Le serveur TCP et le cœur métier s'appuient sur les threads virtuels Java 21 (`Executors.newVirtualThreadPerTaskExecutor()`) et un verrou fin `ReentrantLock` par carte (`CarteState`), garantissant l'absence de double débit ou de dépassement de `Lmax` sous accès concurrents.
- **A4 (Persistance explicite)** : Aucune utilisation d'`ObjectInputStream` sur socket. Les cartes sont persistées au format texte CSV UTF-8 (`;`) via `CarteCsvCodec` dans `data/restou-cartes.csv` (écriture atomique via `.tmp`) et rechargées automatiquement au démarrage du serveur.
- **A5 (Au plus une fois & délai)** : `AcheterTicket` exige un `request_id` (UUID). Les doublons sont filtrés sous verrou et renvoient la réponse mémorisée (`deja_traite = true`) sans re-débiter la carte. Un délai configurable (`server.simulatedDelayMs=300`) est appliqué aux appels distants.
- **A6 (Java RMI)** : Interfaces `RestoUGestionService` et `GestionnaireCallback` (`Remote`), DTOs `Serializable` (`CarteDTO`, `MenuDTO`, `VenteDTO`), exceptions métier, abonnement/désabonnement explicites et suppression automatique des observateurs morts sur `RemoteException`.
- **A7 (gRPC)** : Contrat [restou.proto](commun/src/main/proto/restou.proto) avec `ConsulterSolde`, `AcheterTicket`, et flux serveur `SuivreMenus`. Le client applique `withDeadlineAfter(3000, MILLISECONDS)` et le serveur mappe les erreurs sur `INVALID_ARGUMENT`, `NOT_FOUND` et `FAILED_PRECONDITION`.

---

## 4. Compilation, Tests et Lancement

### Compilation et exécution des tests unitaires / intégration
```powershell
mvn clean install
```
*(Compile les 5 modules, génère les stubs Protobuf/gRPC, exécute les tests de concurrence A3, at-most-once A5, persistance A4, callbacks A6 et bout-en-bout A1–A7, et installe `commun` dans le dépôt Maven local.)*

### Lancement des composants (dans 5 terminaux séparés)
1. **Serveur central** :
   ```powershell
   mvn -pl serveur exec:java
   ```
2. **Tourniquet 1 (`T1`)** :
   ```powershell
   mvn -pl tourniquet exec:java -Dexec.args="T1"
   ```
3. **Tourniquet 2 (`T2`)** :
   ```powershell
   mvn -pl tourniquet exec:java -Dexec.args="T2"
   ```
4. **Gestionnaire (RMI)** :
   ```powershell
   mvn -pl gestionnaire exec:java
   ```
5. **Étudiant (gRPC)** :
   ```powershell
   mvn -pl etudiant exec:java
   ```

### Tableau de bord Web (PC & Téléphone)
Dès le démarrage du serveur central (`mvn -pl serveur exec:java`), une interface web responsive est disponible sur le port `8080` (configurable via `web.port` dans `config.properties`, `-Drestou.webPort=<port>` ou `RESTOU_WEB_PORT`) :
- **Sur le PC :** ouvrez `http://localhost:8080`
- **Sur téléphone (même réseau Wi-Fi) :** ouvrez `http://<IP-DU-PC>:8080` (l'URL exacte est affichée dans la console du serveur au démarrage ainsi que dans l'onglet *Vue globale*).
- **5 onglets intégrés :** *Vue globale & Logs temps réel (SSE)*, *Étudiant (gRPC + rejeu UUID A5)*, *Gestionnaire (RMI + alertes)*, *Tourniquet (TCP/UDP)*, et *Test de charge D4 (500 clients sur threads virtuels)*.

---

## 5. Scénario de démonstration en 6 étapes (3–4 min)

1. **Démarrer le serveur puis `T1` et `T2`** : le serveur journalise `[UDP] Tourniquet T1 en ligne` et `T2 en ligne` dès les premiers heartbeats (toutes les 2 s).
2. **Dans le Gestionnaire (RMI)** :
   - Option `1` : créer la carte `C001` (ex. `Yosra`, solde `2.200` DT) et `C002` (ex. `Mays`, solde `1.000` DT).
   - Option `2` : recharger `C002` de `2.000` DT.
   - Option `3` : publier le menu du jour → **l'Étudiant** le reçoit instantanément via le flux gRPC `SuivreMenus`.
3. **Dans l'Étudiant (gRPC)** :
   - Option `2` : acheter un 1er ticket sur `C001` (`2.200 → 2.000 DT`), puis un 2e ticket (`2.000 → 1.800 DT`, atteignant `Lmax = 2`).
   - Option `2` (3e tentative sur `C001`) : refus `FAILED_PRECONDITION` (*Quota journalier Lmax=2 atteint*).
4. **Rejeu & Seuil `S`** :
   - Option `3` : rejouer le dernier `requestId` → un seul débit, `dejaTraite=true` et même `idVente`.
   - Comme le solde de `C001` (`1.800 DT`) est `< S (2.000 DT)`, **le Gestionnaire reçoit immédiatement l'alerte RMI `SOLDE_FAIBLE`**.
   - *(Bonus)* Option `4` pour montrer `DEADLINE_EXCEEDED` avec `withDeadlineAfter(50ms)` et option `5` pour `NOT_FOUND`.
5. **Dans un Tourniquet (`T1`)** :
   - Saisir `C001` (`PASSAGE C001`) → `OK C001 TICKETS_RESTANTS=1`, puis `C001` → `OK C001 TICKETS_RESTANTS=0`, puis `C001` → `ERR AUCUN_TICKET_DISPONIBLE`.
   - Saisir `PING` → `ERR COMMANDE_INVALIDE`.
6. **Tolérance aux pannes & Persistance** :
   - Arrêter `T2` (`Ctrl+C` ou `quit`) : après 6 s, le serveur détecte la perte de heartbeat UDP sans blocage et alerte le Gestionnaire (`TOURNIQUET_HORS_LIGNE`).
   - Relancer le serveur (`Ctrl+C` puis `mvn -pl serveur exec:java`) : `data/restou-cartes.csv` est rechargé et toutes les cartes, soldes et tickets du jour sont retrouvés.
