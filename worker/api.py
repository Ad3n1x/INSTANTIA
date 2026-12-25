import requests


class WorkerClient:
    def __init__(self, base_url, token=''):
        self.base_url = base_url.rstrip('/')
        self.session = requests.Session()
        self.session.headers.update({'x-worker-token': token} if token else {})

    def claim(self, timeout=15):
        response = self.session.post(f'{self.base_url}/api/worker/claim', timeout=timeout)
        if response.status_code == 204:
            return None
        response.raise_for_status()
        return response.json()

    def update(self, job_id, **patch):
        response = self.session.post(
            f'{self.base_url}/api/worker/jobs/{job_id}', json=patch, timeout=30,
        )
        response.raise_for_status()
        return response.json()

    def get(self, job_id, timeout=15):
        response = self.session.get(f'{self.base_url}/api/jobs/{job_id}', timeout=timeout)
        response.raise_for_status()
        return response.json()
