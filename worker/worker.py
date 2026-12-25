import time
import traceback

from config import Settings
from pipeline import JobCancelled, Pipeline


def main():
    settings = Settings()
    settings.artifact_dir.mkdir(parents=True, exist_ok=True)
    pipeline = Pipeline(settings)
    print(f'Worker connected to {settings.api_url}; artifacts: {settings.artifact_dir}', flush=True)
    current_job = None
    while True:
        try:
            job = pipeline.client.claim()
            if job is None:
                time.sleep(settings.poll_interval)
                continue
            current_job = job
            print(f"Processing {job['id']}", flush=True)
            pipeline.process(job)
            current_job = None
        except JobCancelled:
            if current_job is not None:
                try:
                    pipeline.update(current_job['id'], status='canceled', stage='canceled')
                except Exception:
                    traceback.print_exc()
            current_job = None
        except Exception as error:
            traceback.print_exc()
            if current_job is not None:
                try:
                    # The API requeues transient failures and marks the job
                    # failed only after JOB_MAX_ATTEMPTS deliveries.
                    pipeline.retry(current_job['id'], str(error))
                except Exception:
                    traceback.print_exc()
            current_job = None
            time.sleep(settings.poll_interval)


if __name__ == '__main__':
    main()
