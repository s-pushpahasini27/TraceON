import multiprocessing
import os
import starlette.applications  # the tracer announces a process when a web framework loads


def report_pid(queue):
    queue.put(os.getpid())


if __name__ == "__main__":
    ctx = multiprocessing.get_context("spawn")
    with ctx.Manager() as manager:
        queue = manager.Queue()
        child = ctx.Process(target=report_pid, args=(queue,))
        child.start()
        child.join(10)
        if child.is_alive():
            child.terminate()
            child.join()
            raise RuntimeError("spawned process did not exit")
        assert child.exitcode == 0
        print(os.getpid(), queue.get(timeout=2))

