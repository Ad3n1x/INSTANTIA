import requests


class WorkerClient:
    def __init__(self, base_url, token=''):
        self.base_url = base_url.rstrip('/')
        self.claim_token = ''
        self.session = requests.Session()
        self.session.headers.update({'x-worker-token': token} if token else {})

    def _headers(self):
        return {'x-worker-claim': self.claim_token} if self.claim_token else {}

    def claim(self, timeout=15):
        response = self.session.post(f'{self.base_url}/api/worker/claim', timeout=timeout)
        if response.status_code == 204:
            self.claim_token = ''
            return None
        response.raise_for_status()
        job = response.json()
        self.claim_token = job.get('claimToken', '')
        return job

    def update(self, job_id, **patch):
        response = self.session.post(
            f'{self.base_url}/api/worker/jobs/{job_id}', json=patch,
            headers=self._headers(), timeout=30,
        )
        response.raise_for_status()
        return response.json()

    def retry(self, job_id, error='Render failed; retrying'):
        response = self.session.post(
            f'{self.base_url}/api/worker/jobs/{job_id}/retry',
            json={'error': error}, headers=self._headers(), timeout=30,
        )
        response.raise_for_status()
        return response.json()

    def get(self, job_id, timeout=15):
        response = self.session.get(f'{self.base_url}/api/jobs/{job_id}', timeout=timeout)
        response.raise_for_status()
        return response.json()
