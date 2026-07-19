output "manager_ips" {
  description = "Swarm 매니저 노드 IP 목록"
  value = merge(
    { (multipass_instance.swarm_manager.name) = multipass_instance.swarm_manager.ipv4 },
    { for m in multipass_instance.additional_swarm_manager : m.name => m.ipv4 },
  )
}

output "worker_ips" {
  description = "Swarm 워커 노드 IP 목록"
  value = {
    for w in multipass_instance.swarm_worker : w.name => w.ipv4
  }
}

output "manager_primary_ip" {
  description = "기본 매니저 IP (Swarm join용)"
  value       = multipass_instance.swarm_manager.ipv4
}

output "manager_primary_name" {
  description = "기본 매니저 이름"
  value       = multipass_instance.swarm_manager.name
}

output "swarm_join_token" {
  description = "캡처된 Swarm worker join token (디버그용)"
  value       = local.swarm_worker_join_token
  sensitive   = true
}
