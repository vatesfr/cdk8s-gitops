#!/usr/bin/env bash
# Delete the cluster of the training, Gitea and its repositories included
set -euo pipefail
kind delete cluster --name training
