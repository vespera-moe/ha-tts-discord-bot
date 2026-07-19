output "manager_ips" {
  description = "Swarm 매니저 노드 IP 목록"
  value = {
    for m in multipass_instance.swarm_manager : m.name => m.ipv4
  }
}

output "worker_ips" {
  description = "Swarm 워커 노드 IP 목록"
  value = {
    for w in multipass_instance.swarm_worker : w.name => w.ipv4
  }
}

output "manager_primary_ip" {
  description = "기본 매니저 IP (Swarm join용)"
  value       = multipass_instance.swarm_manager[0].ipv4
}

output "manager_primary_name" {
  description = "기본 매니저 이름"
  value       = multipass_instance.swarm_manager[0].name
}

output "swarm_join_token" {
  description = "캡처된 Swarm worker join token (디버그용)"
  value       = local.swarm_join_token
  sensitive   = true
}
