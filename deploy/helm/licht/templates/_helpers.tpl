{{/* Common name helpers */}}
{{- define "licht.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{- define "licht.fullname" -}}
{{- if .Values.fullnameOverride -}}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" -}}
{{- else -}}
{{- printf "%s-%s" .Release.Name (include "licht.name" .) | trunc 63 | trimSuffix "-" -}}
{{- end -}}
{{- end -}}

{{- define "licht.labels" -}}
app.kubernetes.io/name: {{ include "licht.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version }}
{{- end -}}

{{- define "licht.selectorLabels" -}}
app.kubernetes.io/name: {{ include "licht.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}

{{- define "licht.serviceAccountName" -}}
{{- if .Values.serviceAccount.create -}}
{{- default (include "licht.fullname" .) .Values.serviceAccount.name -}}
{{- else -}}
{{- default "default" .Values.serviceAccount.name -}}
{{- end -}}
{{- end -}}

{{/*
AI-ops agent write verbs (ops.verbs), validated, as a JSON list.
*/}}
{{- define "licht.opsVerbs" -}}
{{- $verbs := list -}}
{{- range (.Values.ops | default dict).verbs | default list -}}
{{- if eq . "" -}}{{- continue -}}{{- end -}}
{{- if not (has . (list "patch" "create" "update" "delete")) -}}
{{- fail (printf "ops.verbs: %q is not one of patch, create, update, delete" .) -}}
{{- end -}}
{{- $verbs = append $verbs . -}}
{{- end -}}
{{- $verbs | uniq | toJson -}}
{{- end -}}
