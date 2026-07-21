import os
import socket
import threading
import time

import psutil
import requests
from flask import Blueprint, jsonify, request


monitoring_bp = Blueprint('monitoring', __name__, url_prefix='/api/monitoring')


def _env_float(name, default):
    try:
        return float(os.getenv(name, default))
    except ValueError:
        return float(default)


def _env_int(name, default):
    try:
        return int(os.getenv(name, default))
    except ValueError:
        return int(default)


def _status_from_percent(value, warning, critical):
    if value >= critical:
        return 2
    if value >= warning:
        return 1
    return 0


def _status_label(status):
    return {0: 'OK', 1: 'WARNING', 2: 'CRITICAL'}.get(status, 'UNKNOWN')


def get_system_metrics():
    disk_path = os.getenv('MONITOR_DISK_PATH') or ('C:\\' if os.name == 'nt' else '/')
    cpu_percent = psutil.cpu_percent(interval=1)
    ram = psutil.virtual_memory()
    disk = psutil.disk_usage(disk_path)

    return {
        'hostname': socket.gethostname(),
        'cpu_percent': round(cpu_percent, 2),
        'ram_percent': round(ram.percent, 2),
        'ram_total_gb': round(ram.total / (1024 ** 3), 2),
        'ram_used_gb': round(ram.used / (1024 ** 3), 2),
        'disk_path': disk_path,
        'disk_percent': round(disk.percent, 2),
        'disk_total_gb': round(disk.total / (1024 ** 3), 2),
        'disk_used_gb': round(disk.used / (1024 ** 3), 2),
    }


def build_icinga_results(metrics):
    cpu_warn = _env_float('MONITOR_CPU_WARNING', 80)
    cpu_crit = _env_float('MONITOR_CPU_CRITICAL', 90)
    ram_warn = _env_float('MONITOR_RAM_WARNING', 80)
    ram_crit = _env_float('MONITOR_RAM_CRITICAL', 90)
    disk_warn = _env_float('MONITOR_DISK_WARNING', 80)
    disk_crit = _env_float('MONITOR_DISK_CRITICAL', 90)

    cpu_status = _status_from_percent(metrics['cpu_percent'], cpu_warn, cpu_crit)
    ram_status = _status_from_percent(metrics['ram_percent'], ram_warn, ram_crit)
    disk_status = _status_from_percent(metrics['disk_percent'], disk_warn, disk_crit)

    return [
        {
            'service': os.getenv('ICINGA_CPU_SERVICE', 'cpu'),
            'exit_status': cpu_status,
            'plugin_output': (
                f"{_status_label(cpu_status)} - CPU {metrics['cpu_percent']}% "
                f"| cpu={metrics['cpu_percent']}%;{cpu_warn};{cpu_crit};0;100"
            ),
        },
        {
            'service': os.getenv('ICINGA_RAM_SERVICE', 'ram'),
            'exit_status': ram_status,
            'plugin_output': (
                f"{_status_label(ram_status)} - RAM {metrics['ram_percent']}% "
                f"({metrics['ram_used_gb']}GB/{metrics['ram_total_gb']}GB) "
                f"| ram={metrics['ram_percent']}%;{ram_warn};{ram_crit};0;100"
            ),
        },
        {
            'service': os.getenv('ICINGA_DISK_SERVICE', 'disk'),
            'exit_status': disk_status,
            'plugin_output': (
                f"{_status_label(disk_status)} - Disk {metrics['disk_path']} "
                f"{metrics['disk_percent']}% ({metrics['disk_used_gb']}GB/"
                f"{metrics['disk_total_gb']}GB) "
                f"| disk={metrics['disk_percent']}%;{disk_warn};{disk_crit};0;100"
            ),
        },
    ]


def send_icinga_result(service_name, exit_status, plugin_output):
    api_url = os.getenv('ICINGA_API_URL', '').rstrip('/')
    api_user = os.getenv('ICINGA_API_USER')
    api_password = os.getenv('ICINGA_API_PASSWORD')
    icinga_host = os.getenv('ICINGA_HOST_NAME', socket.gethostname())
    verify_tls = os.getenv('ICINGA_VERIFY_TLS', 'false').lower() == 'true'

    if not api_url or not api_user or not api_password:
        raise RuntimeError('Missing ICINGA_API_URL, ICINGA_API_USER or ICINGA_API_PASSWORD')

    response = requests.post(
        f'{api_url}/v1/actions/process-check-result',
        params={'service': f'{icinga_host}!{service_name}'},
        json={
            'exit_status': exit_status,
            'plugin_output': plugin_output,
            'check_source': socket.gethostname(),
        },
        auth=(api_user, api_password),
        headers={'Accept': 'application/json'},
        timeout=10,
        verify=verify_tls,
    )
    response.raise_for_status()
    return response.json()


def send_all_monitoring_results():
    metrics = get_system_metrics()
    sent = []

    for result in build_icinga_results(metrics):
        icinga_response = send_icinga_result(
            result['service'],
            result['exit_status'],
            result['plugin_output'],
        )
        sent.append({
            'service': result['service'],
            'exit_status': result['exit_status'],
            'plugin_output': result['plugin_output'],
            'icinga_response': icinga_response,
        })

    return {'metrics': metrics, 'sent': sent}


def _token_is_valid():
    expected_token = os.getenv('MONITORING_TOKEN')
    if not expected_token:
        return True
    return request.headers.get('X-Monitoring-Token') == expected_token


@monitoring_bp.route('/metrics', methods=['GET'])
def metrics():
    if not _token_is_valid():
        return jsonify({'error': 'Unauthorized'}), 401
    return jsonify(get_system_metrics())


@monitoring_bp.route('/send', methods=['POST'])
def send_results():
    if not _token_is_valid():
        return jsonify({'error': 'Unauthorized'}), 401

    try:
        return jsonify(send_all_monitoring_results())
    except Exception as exc:
        return jsonify({'error': str(exc)}), 500


def start_monitoring_loop():
    if os.getenv('MONITORING_ENABLED', 'false').lower() != 'true':
        return

    interval_seconds = _env_int('MONITORING_INTERVAL_SECONDS', 60)

    def loop():
        while True:
            try:
                send_all_monitoring_results()
            except Exception as exc:
                print(f'[monitoring] {exc}', flush=True)
            time.sleep(interval_seconds)

    thread = threading.Thread(target=loop, daemon=True)
    thread.start()
