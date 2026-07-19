# ──────────────────────────────────────────────
# VM Configuration
# ──────────────────────────────────────────────

variable "image" {
  description = "multipass VM 이미지"
  type        = string
  default     = "24.04" # Ubuntu Noble (LTS)
}

variable "vm_prefix" {
  description = "VM 이름 접두사"
  type        = string
  default     = "tts"
}

# ──────────────────────────────────────────────
# Node Count
# ──────────────────────────────────────────────

variable "manager_count" {
  description = "Swarm 매니저 노드 수 (control plane HA를 위해 홀수 권장)"
  type        = number
  default     = 3
}

variable "worker_count" {
  description = "Swarm 워커 노드 수"
  type        = number
  default     = 3
}

# ──────────────────────────────────────────────
# Manager Node Spec
# ──────────────────────────────────────────────

variable "manager_cpu" {
  description = "매니저 노드 CPU 코어 수"
  type        = number
  default     = 2
}

variable "manager_mem" {
  description = "매니저 노드 RAM (GB)"
  type        = number
  default     = 4
}

variable "manager_disk" {
  description = "매니저 노드 디스크 (GB)"
  type        = number
  default     = 15
}

# ──────────────────────────────────────────────
# Worker Node Spec
# ──────────────────────────────────────────────

variable "worker_cpu" {
  description = "워커 노드 CPU 코어 수"
  type        = number
  default     = 4
}

variable "worker_mem" {
  description = "워커 노드 RAM (GB)"
  type        = number
  default     = 4
}

variable "worker_disk" {
  description = "워커 노드 디스크 (GB)"
  type        = number
  default     = 15
}
