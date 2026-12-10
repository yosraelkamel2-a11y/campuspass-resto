package tn.fstsbz.restou.serveur.web;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import io.grpc.ManagedChannel;
import io.grpc.ManagedChannelBuilder;
import io.grpc.StatusRuntimeException;
import tn.fstsbz.restou.commun.config.AppConfig;
import tn.fstsbz.restou.commun.dto.CarteDTO;
import tn.fstsbz.restou.commun.dto.MenuDTO;
import tn.fstsbz.restou.commun.dto.VenteDTO;
import tn.fstsbz.restou.commun.exception.CarteIntrouvableException;
import tn.fstsbz.restou.commun.exception.MontantInvalideException;
import tn.fstsbz.restou.commun.rmi.GestionnaireCallback;
import tn.fstsbz.restou.commun.rmi.RestoUGestionService;
import tn.fstsbz.restou.commun.util.LogUtil;
import tn.fstsbz.restou.commun.util.MontantUtil;
import tn.fstsbz.restou.grpc.AcheterTicketRequest;
import tn.fstsbz.restou.grpc.AcheterTicketResponse;
import tn.fstsbz.restou.grpc.ConsulterSoldeRequest;
import tn.fstsbz.restou.grpc.EtudiantServiceGrpc;
import tn.fstsbz.restou.grpc.SoldeResponse;
import tn.fstsbz.restou.serveur.core.RestoUCoreService;
import tn.fstsbz.restou.serveur.core.ServerEvent;
import tn.fstsbz.restou.serveur.load.LoadTestRunner;
import tn.fstsbz.restou.serveur.rmi.RmiGestionServiceImpl;
import tn.fstsbz.restou.serveur.udp.UdpHeartbeatServer;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.io.OutputStreamWriter;
import java.io.PrintWriter;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.NetworkInterface;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.rmi.RemoteException;
import java.rmi.registry.LocateRegistry;
import java.rmi.registry.Registry;
import java.rmi.server.UnicastRemoteObject;
import java.util.ArrayList;
import java.util.Enumeration;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.ConcurrentLinkedDeque;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;

/**
 * Serveur HTTP embarque (com.sun.net.httpserver) exposant le tableau de bord web
 * sur 0.0.0.0:<webPort> (PC + telephone sur le reseau local).
 * Chaque onglet pilote les vrais protocoles du systeme (gRPC, RMI, TCP, UDP).
 */
public class WebDashboardServer {

    private static final String TAG = "WEB-UI";

    private final int configuredPort;
    private final int tcpPort;
    private final int rmiPort;
    private final int grpcPort;
    private final RestoUCoreService core;
    private final UdpHeartbeatServer udpServer;

    private final ExecutorService executor = Executors.newVirtualThreadPerTaskExecutor();
    private final ConcurrentLinkedDeque<String> managerAlerts = new ConcurrentLinkedDeque<>();

    private HttpServer httpServer;
    private ManagedChannel grpcChannel;
    private EtudiantServiceGrpc.EtudiantServiceBlockingStub grpcStub;
    private volatile RestoUGestionService rmiStub;
    private GestionnaireCallback webRmiCallback;
    private volatile boolean managerSubscribed;

    public WebDashboardServer(int webPort, int tcpPort, int rmiPort, int grpcPort,
                              RestoUCoreService core, UdpHeartbeatServer udpServer) {
        this.configuredPort = webPort;
        this.tcpPort = tcpPort;
        this.rmiPort = rmiPort;
        this.grpcPort = grpcPort;
        this.core = core;
        this.udpServer = udpServer;
    }

    public void start() throws IOException {
        this.grpcChannel = ManagedChannelBuilder
                .forAddress("localhost", grpcPort)
                .usePlaintext()
                .build();
        this.grpcStub = EtudiantServiceGrpc.newBlockingStub(grpcChannel);

        initRmiCallback();

        this.httpServer = HttpServer.create(new InetSocketAddress("0.0.0.0", configuredPort), 0);
        this.httpServer.setExecutor(executor);

        httpServer.createContext("/", ex -> serveStatic(ex, "/web/index.html", "text/html; charset=UTF-8"));
        httpServer.createContext("/styles.css", ex -> serveStatic(ex, "/web/styles.css", "text/css; charset=UTF-8"));
        httpServer.createContext("/app.js", ex -> serveStatic(ex, "/web/app.js", "application/javascript; charset=UTF-8"));
        httpServer.createContext("/img/", this::serveImage);
        httpServer.createContext("/api/state", this::handleState);
        httpServer.createContext("/api/events", this::handleSseEvents);
        httpServer.createContext("/api/etudiant/solde", this::handleEtudiantSolde);
        httpServer.createContext("/api/etudiant/acheter", this::handleEtudiantAcheter);
        httpServer.createContext("/api/gestionnaire/carte", this::handleCreerCarte);
        httpServer.createContext("/api/gestionnaire/recharger", this::handleRechargerCarte);
        httpServer.createContext("/api/gestionnaire/menu", this::handlePublierMenu);
        httpServer.createContext("/api/gestionnaire/alertes", this::handleToggleAlertes);
        httpServer.createContext("/api/tourniquet/passage", this::handleTourniquetPassage);
        httpServer.createContext("/api/loadtest", this::handleLoadTest);

        httpServer.start();
        int actualPort = getPort();
        LogUtil.info(TAG, "Tableau de bord web disponible sur http://localhost:" + actualPort);
        for (String url : getLanUrls(actualPort)) {
            LogUtil.info(TAG, "Acces mobile/reseau local : " + url);
        }
    }

    private void initRmiCallback() {
        try {
            this.webRmiCallback = new GestionnaireCallback() {
                @Override
                public void onAlerte(String typeAlerte, String message, String horodatage) {
                    managerAlerts.addFirst(String.format("[%s] [%s] %s", horodatage, typeAlerte, message));
                    while (managerAlerts.size() > 30) {
                        managerAlerts.pollLast();
                    }
                }
            };
            UnicastRemoteObject.exportObject(this.webRmiCallback, 0);
            getRmiService().sabonnerAlertes(this.webRmiCallback);
            this.managerSubscribed = true;
        } catch (Exception e) {
            LogUtil.warn(TAG, "Impossible d'initialiser le callback RMI web : " + e.getMessage());
        }
    }

    private synchronized RestoUGestionService getRmiService() throws Exception {
        if (rmiStub == null) {
            Registry registry = LocateRegistry.getRegistry("localhost", rmiPort);
            rmiStub = (RestoUGestionService) registry.lookup(RmiGestionServiceImpl.BINDING_NAME);
        }
        return rmiStub;
    }

    public int getPort() {
        return httpServer != null ? httpServer.getAddress().getPort() : configuredPort;
    }

    public void stop() {
        if (httpServer != null) {
            httpServer.stop(0);
        }
        if (webRmiCallback != null) {
            try {
                if (managerSubscribed && rmiStub != null) {
                    rmiStub.seDesabonnerAlertes(webRmiCallback);
                }
                UnicastRemoteObject.unexportObject(webRmiCallback, true);
            } catch (RemoteException ignored) {
            }
        }
        if (grpcChannel != null) {
            grpcChannel.shutdownNow();
        }
        executor.close();
        LogUtil.info(TAG, "Serveur Web arrete.");
    }

    private void serveStatic(HttpExchange ex, String resourcePath, String contentType) throws IOException {
        if (!"GET".equalsIgnoreCase(ex.getRequestMethod())) {
            sendJson(ex, 405, "{\"error\":\"Methode non autorisee\"}");
            return;
        }
        try (InputStream in = WebDashboardServer.class.getResourceAsStream(resourcePath)) {
            if (in == null) {
                sendJson(ex, 404, "{\"error\":\"Ressource introuvable\"}");
                return;
            }
            byte[] bytes = in.readAllBytes();
            ex.getResponseHeaders().set("Content-Type", contentType);
            ex.getResponseHeaders().set("Cache-Control", "no-store");
            ex.sendResponseHeaders(200, bytes.length);
            try (OutputStream out = ex.getResponseBody()) {
                out.write(bytes);
            }
        }
    }

    private void serveImage(HttpExchange ex) throws IOException {
        String path = ex.getRequestURI().getPath();
        if (path == null || path.contains("..") || !path.startsWith("/img/")) {
            sendJson(ex, 404, "{\"error\":\"Image introuvable\"}");
            return;
        }
        String contentType = path.endsWith(".png") ? "image/png"
                : (path.endsWith(".webp") ? "image/webp" : "image/jpeg");
        serveStatic(ex, "/web" + path, contentType);
    }

    private void handleState(HttpExchange ex) throws IOException {
        if (!"GET".equalsIgnoreCase(ex.getRequestMethod())) {
            sendJson(ex, 405, "{\"error\":\"GET requis\"}");
            return;
        }
        AppConfig cfg = core.getConfig();
        List<CarteDTO> cartes = core.listerCartes();
        List<VenteDTO> ventes = core.consulterVentesDuJour();
        MenuDTO menu = core.getMenuDuJour();
        List<UdpHeartbeatServer.TurnstileStatus> turnstiles = udpServer.getTurnstileStatuses();
        List<ServerEvent> events = core.getRecentEvents();
        List<String> lanUrls = getLanUrls(getPort());

        StringBuilder sb = new StringBuilder(2048);
        sb.append('{');
        sb.append("\"config\":{")
                .append("\"binomeN\":").append(cfg.getBinomeN()).append(',')
                .append("\"variant\":").append(JsonUtil.str(cfg.getVariant())).append(',')
                .append("\"lmax\":").append(cfg.getLmax()).append(',')
                .append("\"seuilAlerteDt\":").append(JsonUtil.num(cfg.getSeuilAlerteDt())).append(',')
                .append("\"prixTicketDt\":").append(JsonUtil.num(MontantUtil.millimesToDt(cfg.getPrixTicketMillimes()))).append(',')
                .append("\"tcpPort\":").append(tcpPort).append(',')
                .append("\"udpPort\":").append(udpServer.getPort()).append(',')
                .append("\"rmiPort\":").append(rmiPort).append(',')
                .append("\"grpcPort\":").append(grpcPort).append(',')
                .append("\"webPort\":").append(getPort()).append(',')
                .append("\"simulatedDelayMs\":").append(cfg.getSimulatedDelayMs())
                .append("},");
        sb.append("\"lanUrls\":").append(JsonUtil.toJsonStringList(lanUrls)).append(',');
        sb.append("\"managerSubscribed\":").append(managerSubscribed).append(',');
        sb.append("\"managerAlerts\":").append(JsonUtil.toJsonStringList(new ArrayList<>(managerAlerts))).append(',');

        sb.append("\"menu\":");
        if (menu == null) {
            sb.append("null,");
        } else {
            sb.append('{')
                    .append("\"dateJour\":").append(JsonUtil.str(menu.getDateJour())).append(',')
                    .append("\"entree\":").append(JsonUtil.str(menu.getEntree())).append(',')
                    .append("\"platPrincipal\":").append(JsonUtil.str(menu.getPlatPrincipal())).append(',')
                    .append("\"dessert\":").append(JsonUtil.str(menu.getDessert())).append(',')
                    .append("\"horodatagePublication\":").append(JsonUtil.str(menu.getHorodatagePublication()))
                    .append("},");
        }

        sb.append("\"cartes\":[");
        for (int i = 0; i < cartes.size(); i++) {
            if (i > 0) sb.append(',');
            CarteDTO c = cartes.get(i);
            sb.append(carteToJson(c));
        }
        sb.append("],");

        sb.append("\"ventes\":[");
        for (int i = 0; i < ventes.size(); i++) {
            if (i > 0) sb.append(',');
            VenteDTO v = ventes.get(i);
            sb.append('{')
                    .append("\"idVente\":").append(JsonUtil.str(v.getIdVente())).append(',')
                    .append("\"idCarte\":").append(JsonUtil.str(v.getIdCarte())).append(',')
                    .append("\"requestId\":").append(JsonUtil.str(v.getRequestId())).append(',')
                    .append("\"montantDt\":").append(JsonUtil.num(MontantUtil.millimesToDt(v.getMontantMillimes()))).append(',')
                    .append("\"soldeApresDt\":").append(JsonUtil.num(MontantUtil.millimesToDt(v.getSoldeApresMillimes()))).append(',')
                    .append("\"horodatage\":").append(JsonUtil.str(v.getHorodatage()))
                    .append('}');
        }
        sb.append("],");

        sb.append("\"turnstiles\":[");
        for (int i = 0; i < turnstiles.size(); i++) {
            if (i > 0) sb.append(',');
            UdpHeartbeatServer.TurnstileStatus t = turnstiles.get(i);
            sb.append('{')
                    .append("\"id\":").append(JsonUtil.str(t.id())).append(',')
                    .append("\"online\":").append(t.online()).append(',')
                    .append("\"ageMs\":").append(t.ageMs())
                    .append('}');
        }
        sb.append("],");

        sb.append("\"events\":[");
        for (int i = 0; i < events.size(); i++) {
            if (i > 0) sb.append(',');
            sb.append(eventToJson(events.get(i)));
        }
        sb.append("]}");

        sendJson(ex, 200, sb.toString());
    }

    private void handleSseEvents(HttpExchange ex) throws IOException {
        if (!"GET".equalsIgnoreCase(ex.getRequestMethod())) {
            sendJson(ex, 405, "{\"error\":\"GET requis\"}");
            return;
        }
        ex.getResponseHeaders().set("Content-Type", "text/event-stream; charset=UTF-8");
        ex.getResponseHeaders().set("Cache-Control", "no-cache");
        ex.getResponseHeaders().set("Connection", "keep-alive");
        ex.sendResponseHeaders(200, 0);

        BlockingQueue<ServerEvent> queue = new LinkedBlockingQueue<>(200);
        Consumer<ServerEvent> listener = queue::offer;
        core.subscribeEvents(listener);

        try (OutputStream out = ex.getResponseBody()) {
            out.write(": connected\n\n".getBytes(StandardCharsets.UTF_8));
            out.flush();
            while (true) {
                ServerEvent evt = queue.poll(15, TimeUnit.SECONDS);
                if (evt == null) {
                    out.write(": ping\n\n".getBytes(StandardCharsets.UTF_8));
                } else {
                    String payload = "data: " + eventToJson(evt) + "\n\n";
                    out.write(payload.getBytes(StandardCharsets.UTF_8));
                }
                out.flush();
            }
        } catch (IOException | InterruptedException e) {
            if (e instanceof InterruptedException) {
                Thread.currentThread().interrupt();
            }
        } finally {
            core.unsubscribeEvents(listener);
        }
    }

    private void handleEtudiantSolde(HttpExchange ex) throws IOException {
        if (!"POST".equalsIgnoreCase(ex.getRequestMethod())) {
            sendJson(ex, 405, "{\"error\":\"POST requis\"}");
            return;
        }
        Map<String, String> body = JsonUtil.parseFlatObject(readBody(ex));
        String idCarte = body.getOrDefault("idCarte", "");
        long deadlineMs = parseLongOrDefault(body.get("deadlineMs"), core.getConfig().getGrpcDeadlineMs());

        try {
            SoldeResponse resp = grpcStub
                    .withDeadlineAfter(deadlineMs, TimeUnit.MILLISECONDS)
                    .consulterSolde(ConsulterSoldeRequest.newBuilder().setIdCarte(idCarte).build());

            String json = String.format(
                    "{\"idCarte\":%s,\"nomEtudiant\":%s,\"soldeDt\":%s,\"ticketsAchetesJour\":%d,"
                            + "\"ticketsDisponibles\":%d,\"lmax\":%d,\"alerteSoldeFaible\":%s,\"seuilAlerteDt\":%s}",
                    JsonUtil.str(resp.getIdCarte()), JsonUtil.str(resp.getNomEtudiant()),
                    JsonUtil.num(resp.getSoldeDt()), resp.getTicketsAchetesJour(),
                    resp.getTicketsDisponibles(), resp.getLmax(),
                    resp.getAlerteSoldeFaible(), JsonUtil.num(resp.getSeuilAlerteDt()));
            sendJson(ex, 200, json);
        } catch (StatusRuntimeException e) {
            sendJson(ex, mapGrpcHttpStatus(e),
                    String.format("{\"error\":%s,\"grpcCode\":%s}",
                            JsonUtil.str(e.getStatus().getDescription()),
                            JsonUtil.str(e.getStatus().getCode().name())));
        }
    }

    private void handleEtudiantAcheter(HttpExchange ex) throws IOException {
        if (!"POST".equalsIgnoreCase(ex.getRequestMethod())) {
            sendJson(ex, 405, "{\"error\":\"POST requis\"}");
            return;
        }
        Map<String, String> body = JsonUtil.parseFlatObject(readBody(ex));
        String idCarte = body.getOrDefault("idCarte", "");
        String reqId = body.getOrDefault("requestId", "").trim();
        if (reqId.isEmpty()) {
            reqId = UUID.randomUUID().toString();
        }
        long deadlineMs = parseLongOrDefault(body.get("deadlineMs"), core.getConfig().getGrpcDeadlineMs());

        try {
            AcheterTicketResponse resp = grpcStub
                    .withDeadlineAfter(deadlineMs, TimeUnit.MILLISECONDS)
                    .acheterTicket(AcheterTicketRequest.newBuilder()
                            .setIdCarte(idCarte)
                            .setRequestId(reqId)
                            .build());

            String json = String.format(
                    "{\"idCarte\":%s,\"requestId\":%s,\"idVente\":%s,\"soldeApresDt\":%s,"
                            + "\"ticketsAchetesJour\":%d,\"ticketsDisponibles\":%d,\"lmax\":%d,"
                            + "\"alerteSoldeFaible\":%s,\"dejaTraite\":%s,\"message\":%s}",
                    JsonUtil.str(resp.getIdCarte()), JsonUtil.str(resp.getRequestId()),
                    JsonUtil.str(resp.getIdVente()), JsonUtil.num(resp.getSoldeApresDt()),
                    resp.getTicketsAchetesJour(), resp.getTicketsDisponibles(), resp.getLmax(),
                    resp.getAlerteSoldeFaible(), resp.getDejaTraite(), JsonUtil.str(resp.getMessage()));
            sendJson(ex, 200, json);
        } catch (StatusRuntimeException e) {
            sendJson(ex, mapGrpcHttpStatus(e),
                    String.format("{\"error\":%s,\"grpcCode\":%s,\"requestId\":%s}",
                            JsonUtil.str(e.getStatus().getDescription()),
                            JsonUtil.str(e.getStatus().getCode().name()),
                            JsonUtil.str(reqId)));
        }
    }

    private void handleCreerCarte(HttpExchange ex) throws IOException {
        if (!"POST".equalsIgnoreCase(ex.getRequestMethod())) {
            sendJson(ex, 405, "{\"error\":\"POST requis\"}");
            return;
        }
        Map<String, String> body = JsonUtil.parseFlatObject(readBody(ex));
        try {
            double solde = Double.parseDouble(body.getOrDefault("soldeInitialDt", "0").replace(',', '.'));
            CarteDTO c = getRmiService().creerCarte(body.get("idCarte"), body.get("nomEtudiant"), solde);
            sendJson(ex, 200, carteToJson(c));
        } catch (MontantInvalideException | NumberFormatException e) {
            sendJson(ex, 400, "{\"error\":" + JsonUtil.str(e.getMessage()) + "}");
        } catch (Exception e) {
            sendJson(ex, 500, "{\"error\":" + JsonUtil.str(e.getMessage()) + "}");
        }
    }

    private void handleRechargerCarte(HttpExchange ex) throws IOException {
        if (!"POST".equalsIgnoreCase(ex.getRequestMethod())) {
            sendJson(ex, 405, "{\"error\":\"POST requis\"}");
            return;
        }
        Map<String, String> body = JsonUtil.parseFlatObject(readBody(ex));
        try {
            double montant = Double.parseDouble(body.getOrDefault("montantDt", "0").replace(',', '.'));
            CarteDTO c = getRmiService().rechargerCarte(body.get("idCarte"), montant);
            sendJson(ex, 200, carteToJson(c));
        } catch (CarteIntrouvableException e) {
            sendJson(ex, 404, "{\"error\":" + JsonUtil.str(e.getMessage()) + "}");
        } catch (MontantInvalideException | NumberFormatException e) {
            sendJson(ex, 400, "{\"error\":" + JsonUtil.str(e.getMessage()) + "}");
        } catch (Exception e) {
            sendJson(ex, 500, "{\"error\":" + JsonUtil.str(e.getMessage()) + "}");
        }
    }

    private void handlePublierMenu(HttpExchange ex) throws IOException {
        if (!"POST".equalsIgnoreCase(ex.getRequestMethod())) {
            sendJson(ex, 405, "{\"error\":\"POST requis\"}");
            return;
        }
        Map<String, String> body = JsonUtil.parseFlatObject(readBody(ex));
        try {
            MenuDTO m = getRmiService().publierMenu(
                    body.get("entree"), body.get("platPrincipal"), body.get("dessert"));
            String json = String.format(
                    "{\"dateJour\":%s,\"entree\":%s,\"platPrincipal\":%s,\"dessert\":%s,\"horodatagePublication\":%s}",
                    JsonUtil.str(m.getDateJour()), JsonUtil.str(m.getEntree()),
                    JsonUtil.str(m.getPlatPrincipal()), JsonUtil.str(m.getDessert()),
                    JsonUtil.str(m.getHorodatagePublication()));
            sendJson(ex, 200, json);
        } catch (Exception e) {
            sendJson(ex, 500, "{\"error\":" + JsonUtil.str(e.getMessage()) + "}");
        }
    }

    private void handleToggleAlertes(HttpExchange ex) throws IOException {
        if (!"POST".equalsIgnoreCase(ex.getRequestMethod())) {
            sendJson(ex, 405, "{\"error\":\"POST requis\"}");
            return;
        }
        Map<String, String> body = JsonUtil.parseFlatObject(readBody(ex));
        boolean subscribe = !"false".equalsIgnoreCase(body.getOrDefault("subscribe", "true"));
        try {
            if (subscribe && !managerSubscribed) {
                getRmiService().sabonnerAlertes(webRmiCallback);
                managerSubscribed = true;
            } else if (!subscribe && managerSubscribed) {
                getRmiService().seDesabonnerAlertes(webRmiCallback);
                managerSubscribed = false;
            }
            sendJson(ex, 200, "{\"managerSubscribed\":" + managerSubscribed + "}");
        } catch (Exception e) {
            sendJson(ex, 500, "{\"error\":" + JsonUtil.str(e.getMessage()) + "}");
        }
    }

    private void handleTourniquetPassage(HttpExchange ex) throws IOException {
        if (!"POST".equalsIgnoreCase(ex.getRequestMethod())) {
            sendJson(ex, 405, "{\"error\":\"POST requis\"}");
            return;
        }
        Map<String, String> body = JsonUtil.parseFlatObject(readBody(ex));
        String command = body.getOrDefault("command", "").trim();
        if (command.isEmpty()) {
            String idCarte = body.getOrDefault("idCarte", "").trim();
            command = idCarte.isEmpty() ? "PING" : ("PASSAGE " + idCarte);
        }

        try (Socket socket = new Socket("localhost", tcpPort);
             BufferedReader in = new BufferedReader(
                     new InputStreamReader(socket.getInputStream(), StandardCharsets.UTF_8));
             PrintWriter out = new PrintWriter(
                     new OutputStreamWriter(socket.getOutputStream(), StandardCharsets.UTF_8), true)) {
            socket.setSoTimeout(3000);
            out.println(command);
            String response = in.readLine();
            String json = String.format("{\"sent\":%s,\"response\":%s,\"ok\":%s}",
                    JsonUtil.str(command), JsonUtil.str(response),
                    response != null && response.startsWith("OK "));
            sendJson(ex, 200, json);
        } catch (IOException e) {
            sendJson(ex, 500, "{\"error\":" + JsonUtil.str("Erreur TCP : " + e.getMessage()) + "}");
        }
    }

    private void handleLoadTest(HttpExchange ex) throws IOException {
        if (!"POST".equalsIgnoreCase(ex.getRequestMethod())) {
            sendJson(ex, 405, "{\"error\":\"POST requis\"}");
            return;
        }
        try {
            LoadTestRunner.LoadTestResult res = LoadTestRunner.run500Clients(core, grpcPort);
            String json = String.format(
                    "{\"totalRequests\":%d,\"cardsUsed\":%d,\"lmax\":%d,\"succeeded\":%d,"
                            + "\"rejected\":%d,\"deduplicatedReplays\":%d,\"errors\":%d,"
                            + "\"durationMs\":%d,\"throughputReqPerSec\":%s,\"avgLatencyMs\":%s,"
                            + "\"p95LatencyMs\":%s,\"consistencyOk\":%s,\"consistencyDetails\":%s}",
                    res.totalRequests(), res.cardsUsed(), res.lmax(), res.succeeded(),
                    res.rejected(), res.deduplicatedReplays(), res.errors(),
                    res.durationMs(), JsonUtil.numRaw(res.throughputReqPerSec()),
                    JsonUtil.numRaw(res.avgLatencyMs()), JsonUtil.numRaw(res.p95LatencyMs()),
                    res.consistencyOk(), JsonUtil.str(res.consistencyDetails()));
            sendJson(ex, 200, json);
        } catch (Exception e) {
            sendJson(ex, 500, "{\"error\":" + JsonUtil.str(e.getMessage()) + "}");
        }
    }

    private static String carteToJson(CarteDTO c) {
        return String.format(
                "{\"idCarte\":%s,\"nomEtudiant\":%s,\"soldeDt\":%s,\"ticketsAchetesJour\":%d,"
                        + "\"ticketsDisponibles\":%d,\"dateJour\":%s}",
                JsonUtil.str(c.getIdCarte()), JsonUtil.str(c.getNomEtudiant()),
                JsonUtil.num(c.getSoldeDt()), c.getTicketsAchetesJour(),
                c.getTicketsDisponibles(), JsonUtil.str(c.getDateJour()));
    }

    private static String eventToJson(ServerEvent evt) {
        return String.format(
                "{\"id\":%d,\"timestamp\":%s,\"category\":%s,\"level\":%s,\"message\":%s}",
                evt.id(), JsonUtil.str(evt.timestamp()), JsonUtil.str(evt.category()),
                JsonUtil.str(evt.level()), JsonUtil.str(evt.message()));
    }

    private static int mapGrpcHttpStatus(StatusRuntimeException e) {
        return switch (e.getStatus().getCode()) {
            case NOT_FOUND -> 404;
            case INVALID_ARGUMENT -> 400;
            case FAILED_PRECONDITION -> 409;
            case DEADLINE_EXCEEDED -> 504;
            default -> 500;
        };
    }

    private static long parseLongOrDefault(String raw, long fallback) {
        if (raw == null || raw.isBlank()) return fallback;
        try {
            return Long.parseLong(raw.trim());
        } catch (NumberFormatException e) {
            return fallback;
        }
    }

    private static String readBody(HttpExchange ex) throws IOException {
        try (InputStream in = ex.getRequestBody()) {
            return new String(in.readAllBytes(), StandardCharsets.UTF_8);
        }
    }

    private static void sendJson(HttpExchange ex, int status, String json) throws IOException {
        byte[] bytes = json.getBytes(StandardCharsets.UTF_8);
        ex.getResponseHeaders().set("Content-Type", "application/json; charset=UTF-8");
        ex.getResponseHeaders().set("Cache-Control", "no-store");
        ex.sendResponseHeaders(status, bytes.length);
        try (OutputStream out = ex.getResponseBody()) {
            out.write(bytes);
        }
    }

    private static List<String> getLanUrls(int port) {
        List<String> urls = new ArrayList<>();
        try {
            Enumeration<NetworkInterface> ifaces = NetworkInterface.getNetworkInterfaces();
            while (ifaces.hasMoreElements()) {
                NetworkInterface nif = ifaces.nextElement();
                if (!nif.isUp() || nif.isLoopback() || nif.isVirtual()) continue;
                Enumeration<InetAddress> addrs = nif.getInetAddresses();
                while (addrs.hasMoreElements()) {
                    InetAddress addr = addrs.nextElement();
                    if (addr instanceof Inet4Address && !addr.isLoopbackAddress()) {
                        urls.add("http://" + addr.getHostAddress() + ":" + port);
                    }
                }
            }
        } catch (Exception ignored) {
        }
        return urls;
    }
}
