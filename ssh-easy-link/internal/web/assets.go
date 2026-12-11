package web

import (
	"embed"
	"io"
	"io/fs"
	"mime"
	"net/http"
	"path"
	"strings"
)

//go:embed all:dist
var distFS embed.FS

const contentSecurityPolicy = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'none'"

func setSecurityHeaders(h http.Header) {
	h.Set("Cache-Control", "no-store")
	h.Set("Referrer-Policy", "no-referrer")
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("X-Frame-Options", "DENY")
	h.Set("Cross-Origin-Resource-Policy", "same-origin")
	h.Set("Content-Security-Policy", contentSecurityPolicy)
}

func serveStaticAsset(w http.ResponseWriter, assets fs.FS, urlPath string) bool {
	if assets == nil {
		assets = distFS
	}
	if urlPath == "" || urlPath[0] != '/' || strings.Contains(urlPath, "\\") {
		return false
	}
	var rel string
	if urlPath == "/" {
		rel = "dist/index.html"
	} else {
		cleaned := path.Clean(urlPath)
		if cleaned != urlPath || cleaned == "/" {
			return false
		}
		for seg := range strings.SplitSeq(strings.TrimPrefix(cleaned, "/"), "/") {
			if seg == "" || strings.HasPrefix(seg, ".") {
				return false
			}
		}
		rel = "dist" + cleaned
	}
	f, err := assets.Open(rel)
	if err != nil {
		return false
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || info.IsDir() {
		return false
	}
	setSecurityHeaders(w.Header())
	w.Header().Set("Content-Type", mimeForPath(rel))
	w.WriteHeader(http.StatusOK)
	_, _ = io.Copy(w, f)
	return true
}

func mimeForPath(rel string) string {
	switch strings.ToLower(path.Ext(rel)) {
	case ".html":
		return "text/html; charset=utf-8"
	case ".js", ".mjs":
		return "text/javascript; charset=utf-8"
	case ".css":
		return "text/css; charset=utf-8"
	case ".json":
		return "application/json; charset=utf-8"
	case ".svg":
		return "image/svg+xml"
	case ".png":
		return "image/png"
	case ".ico":
		return "image/x-icon"
	case ".woff2":
		return "font/woff2"
	case ".woff":
		return "font/woff"
	case ".ttf":
		return "font/ttf"
	default:
		if detected := mime.TypeByExtension(path.Ext(rel)); detected != "" {
			return detected
		}
		return "application/octet-stream"
	}
}
