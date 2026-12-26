{{- /*
Rendered by Caddy on every request from the container's environment, so one image serves any
domain. Each URL defaults to its subdomain of LUMAVAULT_DOMAIN over https. The Cast application
ID is empty unless set, which leaves Chromecast off. toJson escapes the values, so a stray quote
cannot break the script.
*/ -}}
{{- $domain := env "LUMAVAULT_DOMAIN" -}}
{{- if not $domain }}{{ fail "LUMAVAULT_DOMAIN is not set" }}{{ end -}}
{{- $config := dict
	"apiUrl" (env "LUMAVAULT_API_URL" | default (printf "https://api.%s" $domain))
	"gatewayUrl" (env "LUMAVAULT_GATEWAY_URL" | default (printf "https://storage.%s" $domain))
	"portalUrl" (env "LUMAVAULT_PORTAL_URL" | default (printf "https://portal.%s" $domain))
	"appUrls" (dict "cinema" (env "LUMAVAULT_CINEMA_URL" | default (printf "https://cinema.%s" $domain)))
	"castAppId" (env "LUMAVAULT_CAST_APP_ID")
-}}
// Runtime settings for this deployment. Keys already set inline before this script keep winning.
window.__LUMAVAULT_CONFIG__ = Object.assign({{ toJson $config }}, window.__LUMAVAULT_CONFIG__)
