//! Исходящие соединения: TCP и TLS (rustls, корневые сертификаты Mozilla; свои — в файле SSL_CERT_FILE), WebSocket.

use crate::io_error;
use hyper::header::{HeaderValue, USER_AGENT};
use hyper::Uri;
use std::sync::{Arc, LazyLock};
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::TcpStream;
use tokio_rustls::rustls::pki_types::pem::PemObject;
use tokio_rustls::rustls::pki_types::{CertificateDer, ServerName};
use tokio_rustls::rustls::{crypto::aws_lc_rs, ClientConfig, RootCertStore};
use tokio_rustls::TlsConnector;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;
use tokio_tungstenite::{client_async_with_config, WebSocketStream};

/// Как сервис называет себя чужим серверам.
pub const AGENT: &str = concat!("maincraft-show/", env!("CARGO_PKG_VERSION"));
/// Кадры моста — до 64 КиБ; остальное — запас на чужие серверы.
const MAX_MESSAGE: usize = 1 << 20;

pub trait Stream: AsyncRead + AsyncWrite + Send + Unpin {}
impl<T: AsyncRead + AsyncWrite + Send + Unpin> Stream for T {}

pub type Socket = WebSocketStream<Box<dyn Stream>>;

static TLS: LazyLock<Arc<ClientConfig>> = LazyLock::new(|| {
    let mut roots = RootCertStore::from_iter(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    if let Some(file) = std::env::var_os("SSL_CERT_FILE") {
        let own = CertificateDer::pem_file_iter(file).into_iter().flatten();
        roots.add_parsable_certificates(own.flatten());
    }
    let config = ClientConfig::builder_with_provider(Arc::new(aws_lc_rs::default_provider()))
        .with_safe_default_protocol_versions()
        .expect("aws-lc умеет TLS 1.2 и 1.3")
        .with_root_certificates(roots)
        .with_no_client_auth();
    Arc::new(config)
});

/// Соединиться с хостом из http(s):// или ws(s)://. Ошибка — код без адреса.
pub async fn connect(uri: &Uri) -> Result<Box<dyn Stream>, String> {
    let tls = matches!(uri.scheme_str(), Some("https" | "wss"));
    let host = uri.host().unwrap_or_default();
    let host = host.trim_start_matches('[').trim_end_matches(']');
    let port = uri.port_u16().unwrap_or(if tls { 443 } else { 80 });
    let tcp = TcpStream::connect((host, port))
        .await
        .map_err(|e| io_error::code(&e))?;
    let _ = tcp.set_nodelay(true);
    if !tls {
        return Ok(Box::new(tcp));
    }
    let name = ServerName::try_from(host.to_string()).map_err(|e| e.to_string())?;
    let stream = TlsConnector::from(TLS.clone())
        .connect(name, tcp)
        .await
        .map_err(|e| e.to_string())?;
    Ok(Box::new(stream))
}

/// Открыть WebSocket по адресу ws(s)://. Ошибка — без адреса.
pub async fn websocket(url: &str) -> Result<Socket, String> {
    let uri: Uri = url.parse().map_err(|_| "неверный адрес".to_string())?;
    let io = connect(&uri).await?;
    let mut request = uri.into_client_request().map_err(|e| e.to_string())?;
    let agent = HeaderValue::from_static(AGENT);
    request.headers_mut().insert(USER_AGENT, agent);
    let config = WebSocketConfig::default()
        .read_buffer_size(16 * 1024)
        .write_buffer_size(0)
        .max_message_size(Some(MAX_MESSAGE))
        .max_frame_size(Some(MAX_MESSAGE));
    let (socket, _) = client_async_with_config(request, io, Some(config))
        .await
        .map_err(|e| e.to_string())?;
    Ok(socket)
}
