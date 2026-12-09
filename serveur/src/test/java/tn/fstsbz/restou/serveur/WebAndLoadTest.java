package tn.fstsbz.restou.serveur;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import tn.fstsbz.restou.commun.config.AppConfig;
import tn.fstsbz.restou.serveur.core.RestoUCoreService;
import tn.fstsbz.restou.serveur.grpc.GrpcEtudiantServiceImpl;
import tn.fstsbz.restou.serveur.rmi.RmiGestionServiceImpl;
import tn.fstsbz.restou.serveur.tcp.TcpTourniquetServer;
import tn.fstsbz.restou.serveur.udp.UdpHeartbeatServer;
import tn.fstsbz.restou.serveur.web.WebDashboardServer;

import java.net.ServerSocket;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.file.Path;

import static org.junit.jupiter.api.Assertions.*;

/**
 * Verifie le serveur HTTP embarque, ses endpoints REST (gRPC/RMI/TCP) et le test de charge D4 (500 clients).
 */
class WebAndLoadTest {

    private static int findFreePort() throws Exception {
        try (ServerSocket ss = new ServerSocket(0)) {
            return ss.getLocalPort();
        }
    }

    @Test
    void webDashboardAnd500ClientLoadTestWorkEndToEnd(@TempDir Path tempDir) throws Exception {
        int rmiPort = findFreePort();
        AppConfig cfg = AppConfig.builder()
                .binomeN(1)
                .simulatedDelayMs(5)
                .udpReceiveTimeoutMs(100)
                .udpOfflineTimeoutMs(2000)
                .cartesFile(tempDir.resolve("cartes-web.csv").toString())
                .webPort(0)
                .build();

        RestoUCoreService core = new RestoUCoreService(cfg);
        TcpTourniquetServer tcpServer = new TcpTourniquetServer(0, core);
        UdpHeartbeatServer udpServer = new UdpHeartbeatServer(0, 100, 2000, core);
        RmiGestionServiceImpl rmiService = new RmiGestionServiceImpl(core);
        GrpcEtudiantServiceImpl grpcServer = new GrpcEtudiantServiceImpl(0, core);

        tcpServer.start();
        udpServer.start();
        rmiService.startRegistry(rmiPort);
        grpcServer.start();

        WebDashboardServer webServer = new WebDashboardServer(
                0, tcpServer.getPort(), rmiPort, grpcServer.getPort(), core, udpServer);
        webServer.start();

        HttpClient http = HttpClient.newHttpClient();
        String base = "http://localhost:" + webServer.getPort();

        try {
            HttpResponse<String> html = http.send(
                    HttpRequest.newBuilder(URI.create(base + "/")).GET().build(),
                    HttpResponse.BodyHandlers.ofString());
            assertEquals(200, html.statusCode());
            assertTrue(html.body().contains("RestoU Connect"));

            HttpResponse<String> createCard = http.send(
                    HttpRequest.newBuilder(URI.create(base + "/api/gestionnaire/carte"))
                            .header("Content-Type", "application/json")
                            .POST(HttpRequest.BodyPublishers.ofString(
                                    "{\"idCarte\":\"W001\",\"nomEtudiant\":\"Web User\",\"soldeInitialDt\":2.200}"))
                            .build(),
                    HttpResponse.BodyHandlers.ofString());
            assertEquals(200, createCard.statusCode());

            HttpResponse<String> buy = http.send(
                    HttpRequest.newBuilder(URI.create(base + "/api/etudiant/acheter"))
                            .header("Content-Type", "application/json")
                            .POST(HttpRequest.BodyPublishers.ofString("{\"idCarte\":\"W001\"}"))
                            .build(),
                    HttpResponse.BodyHandlers.ofString());
            assertEquals(200, buy.statusCode());
            assertTrue(buy.body().contains("\"soldeApresDt\":2.000"));

            HttpResponse<String> pass = http.send(
                    HttpRequest.newBuilder(URI.create(base + "/api/tourniquet/passage"))
                            .header("Content-Type", "application/json")
                            .POST(HttpRequest.BodyPublishers.ofString("{\"idCarte\":\"W001\"}"))
                            .build(),
                    HttpResponse.BodyHandlers.ofString());
            assertEquals(200, pass.statusCode());
            assertTrue(pass.body().contains("OK W001 TICKETS_RESTANTS=0"));

            HttpResponse<String> loadRes = http.send(
                    HttpRequest.newBuilder(URI.create(base + "/api/loadtest"))
                            .header("Content-Type", "application/json")
                            .POST(HttpRequest.BodyPublishers.ofString("{}"))
                            .build(),
                    HttpResponse.BodyHandlers.ofString());
            assertEquals(200, loadRes.statusCode());
            assertTrue(loadRes.body().contains("\"totalRequests\":500"));
            assertTrue(loadRes.body().contains("\"errors\":0"));
            assertTrue(loadRes.body().contains("\"consistencyOk\":true"));
        } finally {
            webServer.stop();
            grpcServer.stop();
            rmiService.stop();
            udpServer.stop();
            tcpServer.stop();
        }
    }
}
