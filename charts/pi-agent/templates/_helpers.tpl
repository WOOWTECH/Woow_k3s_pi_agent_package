{{- define "pi-agent.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{- define "pi-agent.fullname" -}}
{{- if .Values.fullnameOverride -}}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" -}}
{{- else -}}
{{- printf "%s" (include "pi-agent.name" .) | trunc 63 | trimSuffix "-" -}}
{{- end -}}
{{- end -}}

{{- define "pi-agent.labels" -}}
app.kubernetes.io/name: {{ include "pi-agent.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
app.kubernetes.io/part-of: pi-agent
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" }}
{{- end -}}

{{- define "pi-agent.selectorLabels" -}}
app: {{ include "pi-agent.fullname" . }}
{{- end -}}

{{- define "pi-agent.image" -}}
{{ .Values.image.repository }}:{{ .Values.image.tag | default .Chart.AppVersion }}
{{- end -}}

{{- define "pi-agent.pvcName" -}}
{{- if .Values.persistence.existingClaim -}}
{{ .Values.persistence.existingClaim }}
{{- else -}}
{{ include "pi-agent.fullname" . }}-data
{{- end -}}
{{- end -}}

{{/*
Marks the `helm test` Pod. The Pod already carries app.kubernetes.io/instance
from pi-agent.labels, so this adds only the component half — repeating the
instance label here would emit a duplicate YAML key.
*/}}
{{- define "pi-agent.testLabels" -}}
pi-agent.woowtech.io/component: helm-test
{{- end -}}

{{/*
NetworkPolicy selector for that same Pod: both halves, so one release's test Pod
cannot reach another release's Service. Must stay in step with the labels above.
*/}}
{{- define "pi-agent.testSelectorLabels" -}}
app.kubernetes.io/instance: {{ .Release.Name }}
{{ include "pi-agent.testLabels" . }}
{{- end -}}

{{/*
Pi Web's loopback port behind the settings gateway (piWeb.upstreamPort). It
shares the Pod's network namespace with the gateway (piWeb.port), the nginx
sidecar (nginx.port) and ttyd (ttyd.port), so a collision would stop Pi Web
from starting on every boot: refuse to render instead.
*/}}
{{- define "pi-agent.upstreamPort" -}}
{{- $port := dig "upstreamPort" 30143 .Values.piWeb -}}
{{- if not (or (kindIs "int" $port) (kindIs "int64" $port) (kindIs "float64" $port)) -}}
{{- fail "piWeb.upstreamPort must be a port number" -}}
{{- end -}}
{{- if and (kindIs "float64" $port) (ne $port (float64 (int $port))) -}}
{{- fail "piWeb.upstreamPort must be a port number" -}}
{{- end -}}
{{- $port = int $port -}}
{{- if or (lt $port 1) (gt $port 65535) -}}
{{- fail "piWeb.upstreamPort must be between 1 and 65535" -}}
{{- end -}}
{{- range $name, $other := dict "piWeb.port" .Values.piWeb.port "nginx.port" .Values.nginx.port "ttyd.port" .Values.ttyd.port -}}
{{- if eq $port (int $other) -}}
{{- fail (printf "piWeb.upstreamPort (%d) must differ from %s" $port $name) -}}
{{- end -}}
{{- end -}}
{{- $port -}}
{{- end -}}

{{/*
"true" or "false" for PI_AI_ACCOUNTS_ENABLED. Only a YAML boolean is accepted:
the image turns the page on for the exact string "true" and a quoted "false"
would otherwise read as set.
*/}}
{{- define "pi-agent.aiAccountsEnabled" -}}
{{- $enabled := dig "aiAccounts" "enabled" false .Values.piWeb -}}
{{- if not (kindIs "bool" $enabled) -}}
{{- fail "piWeb.aiAccounts.enabled must be true or false" -}}
{{- end -}}
{{- ternary "true" "false" $enabled -}}
{{- end -}}
