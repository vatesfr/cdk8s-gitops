#!/usr/bin/env bash
# The cluster of the training: kind, Gitea (user training, password training), Flux.
# Needs kind, kubectl and flux (00-prerequisites.md), and Docker.
set -euo pipefail
cd "$(dirname "$0")"
context=kind-training

if kind get clusters 2>/dev/null | grep -qx training; then
  echo "The cluster training exists: ./down.sh first to start again"
else
  kind create cluster --config kind.yaml
fi

echo "=== Gitea"
kubectl --context "$context" apply -f gitea.yaml
kubectl --context "$context" -n gitea rollout status deployment/gitea --timeout=5m
# the data is in an emptyDir: the user is created again after a restart of the pod
kubectl --context "$context" -n gitea exec deployment/gitea -- \
  gitea admin user create --username training --password training \
  --email training@example.com --admin --must-change-password=false ||
  echo "(the user training exists already)"

echo "=== Flux"
flux --context "$context" install
flux --context "$context" check

echo
echo "Ready: Gitea on http://localhost:3000 (training / training), Flux in flux-system"
