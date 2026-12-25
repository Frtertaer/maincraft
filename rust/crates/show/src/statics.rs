//! Статика: оверлей OBS и его ES-модули из `modules/` по пути `/m/…` и короткий адрес `/overlay`.
//!
//! Отдаются только файлы с безопасными расширениями, без тестов, скрытых файлов и выхода за корень (в том числе по
//! символьной ссылке). HTML и JS — без кеша: обновление сервиса сразу доходит до OBS. Токен оверлея приходит в адресе
//! страницы: страница не хранится (no-store), а `Referrer-Policy: no-referrer` не даёт адресу уйти в Referer.

use crate::http::{self, Response};
use crate::service::Service;
use hyper::header::{self, HeaderName, HeaderValue};
use hyper::{Method, Request, StatusCode};
use percent_encoding::percent_decode_str;
use std::io;
use std::path::{Path, PathBuf};

const PREFIX: &str = "/m/";
const OVERLAY_PAGE: &str = "/m/stream-overlay/overlay.html";

const HTML: &str = "text/html; charset=utf-8";
const TYPES: [(&str, &str); 8] = [
    ("html", HTML),
    ("js", "text/javascript; charset=utf-8"),
    ("mjs", "text/javascript; charset=utf-8"),
    ("css", "text/css; charset=utf-8"),
    ("json", "application/json; charset=utf-8"),
    ("png", "image/png"),
    ("svg", "image/svg+xml"),
    ("woff2", "font/woff2"),
];

/// Каждый `%` — с двумя шестнадцатеричными цифрами.
fn percent_ok(s: &str) -> bool {
    s.split('%')
        .skip(1)
        .all(|p| p.len() >= 2 && p.bytes().take(2).all(|b| b.is_ascii_hexdigit()))
}

/// Часть пути после `/m/` → путь внутри корня и тип содержимого; None — отдавать нельзя.
fn resolve(rel: &str) -> Option<(PathBuf, &'static str)> {
    let rel = Some(rel).filter(|r| percent_ok(r))?;
    let rel = percent_decode_str(rel).decode_utf8().ok()?;
    let hidden = |part: &str| {
        part.is_empty() || part.starts_with('.') || matches!(part, "test" | "node_modules")
    };
    if rel.contains(['\0', '\\']) || rel.split('/').any(hidden) {
        return None;
    }
    let file = PathBuf::from(rel.as_ref());
    let ext = file.extension()?.to_str()?.to_ascii_lowercase();
    let (_, content_type) = TYPES.iter().find(|(e, _)| *e == ext)?;
    Some((file, content_type))
}

/// Прочитать файл под корнем; ссылка наружу — PermissionDenied.
fn load(root: &Path, rel: &Path) -> io::Result<Vec<u8>> {
    let file = root.join(rel).canonicalize()?;
    if !file.starts_with(root) {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    if !file.is_file() {
        return Err(io::ErrorKind::NotFound.into());
    }
    std::fs::read(file)
}

fn forbidden() -> Response {
    http::text(StatusCode::FORBIDDEN, "forbidden\n")
}

fn set(res: &mut Response, name: HeaderName, value: &'static str) {
    res.headers_mut()
        .insert(name, HeaderValue::from_static(value));
}

/// `/overlay?…` → страница оверлея с источником live; остальные параметры (token, stats…) сохраняются.
fn overlay(query: &str) -> Response {
    let given: Vec<_> = form_urlencoded::parse(query.as_bytes()).collect();
    let mut out = form_urlencoded::Serializer::new(String::new());
    out.extend_pairs(&given);
    if !given.iter().any(|(k, _)| k == "source") {
        out.append_pair("source", "live");
    }
    let mut res = http::empty(StatusCode::FOUND);
    let to = format!("{OVERLAY_PAGE}?{}", out.finish());
    let to = HeaderValue::from_str(&to).expect("параметры закодированы");
    res.headers_mut().insert(header::LOCATION, to);
    set(&mut res, header::CACHE_CONTROL, "no-store");
    set(&mut res, header::REFERRER_POLICY, "no-referrer");
    res
}

/// Ответ или None — путь не наш.
pub async fn respond<B>(service: &Service, req: &Request<B>) -> Option<Response> {
    if req.method() != Method::GET && req.method() != Method::HEAD {
        return None;
    }
    let path = req.uri().path();
    if matches!(path, "/overlay" | "/overlay/") {
        return Some(overlay(req.uri().query().unwrap_or_default()));
    }
    let Some((rel, content_type)) = resolve(path.strip_prefix(PREFIX)?) else {
        return Some(forbidden());
    };
    let root = service.cfg.static_root.clone();
    let read = tokio::task::spawn_blocking(move || load(&root, &rel)).await;
    let body = match read.unwrap_or_else(|_| Err(io::ErrorKind::Other.into())) {
        Ok(body) => body,
        Err(e) => {
            return Some(match e.kind() {
                io::ErrorKind::NotFound | io::ErrorKind::NotADirectory => {
                    http::text(StatusCode::NOT_FOUND, "not found\n")
                }
                io::ErrorKind::PermissionDenied => forbidden(),
                _ => http::text(StatusCode::INTERNAL_SERVER_ERROR, "error\n"),
            })
        }
    };
    let mut res = http::file(body, content_type);
    // страница — с токеном в адресе: не хранить; модули — перепроверять при каждой загрузке
    let cache = if content_type == HTML {
        "no-store"
    } else {
        "no-cache"
    };
    set(&mut res, header::CACHE_CONTROL, cache);
    set(&mut res, header::REFERRER_POLICY, "no-referrer");
    set(&mut res, header::X_CONTENT_TYPE_OPTIONS, "nosniff");
    Some(res)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_dir::TestDir;

    #[test]
    fn only_safe_paths() {
        let ok = |rel: &str| resolve(rel).map(|(p, t)| (p.to_string_lossy().into_owned(), t));
        assert_eq!(
            ok("stream-overlay/overlay.html"),
            Some(("stream-overlay/overlay.html".into(), HTML))
        );
        assert_eq!(
            ok("a/b%20c.JS").map(|(p, _)| p),
            Some("a/b c.JS".to_string())
        );
        for bad in [
            "",
            "a/../b.js",
            "%2e%2e/package.json",
            "a%2f..%2fb.js",
            "a//b.js",
            ".env",
            "a/.git/x.js",
            "bridge/test/x.mjs",
            "x/node_modules/y.js",
            "a.exe",
            "noext",
            "a%5cb.js",
            "a%00.js",
            "a%zz.js",
            "a%f",
            "%ff.js",
        ] {
            assert_eq!(ok(bad), None, "{bad}");
        }
    }

    #[test]
    fn links_out_of_the_root_are_refused() {
        let dir = TestDir::new("statics");
        let root = PathBuf::from(dir.path("root"));
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(dir.path("secret.js"), "outside").unwrap();
        std::fs::write(root.join("in.js"), "inside").unwrap();
        std::os::unix::fs::symlink(dir.path("secret.js"), root.join("out.js")).unwrap();
        let root = root.canonicalize().unwrap();
        assert_eq!(load(&root, Path::new("in.js")).unwrap(), b"inside");
        let kind = |rel: &str| load(&root, Path::new(rel)).unwrap_err().kind();
        assert_eq!(kind("out.js"), io::ErrorKind::PermissionDenied);
        assert_eq!(kind("absent.js"), io::ErrorKind::NotFound);
    }

    #[test]
    fn overlay_redirect_keeps_the_token() {
        let to = |q| {
            overlay(q).headers()[header::LOCATION]
                .to_str()
                .unwrap()
                .to_string()
        };
        assert_eq!(
            to("token=a.b%2Bc&stats=1"),
            "/m/stream-overlay/overlay.html?token=a.b%2Bc&stats=1&source=live"
        );
        assert_eq!(
            to("source=demo"),
            "/m/stream-overlay/overlay.html?source=demo"
        );
    }
}
