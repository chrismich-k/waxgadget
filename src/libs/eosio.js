import axios from 'axios';

// timeout for a single API request; a failed/timed out request is retried by the callers
export const API_TIMEOUT_MS = 15000;

/**
 * Waits ms milliseconds. Rejects immediately (with the signal's abort reason)
 * when the optional AbortSignal is or becomes aborted, so retry pauses can be cancelled.
 * @param {number} ms
 * @param {AbortSignal} [signal]
 * @returns {Promise<void>}
 */
export function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export const fetchEosioTable = async ({
  api_url,
  code,
  scope,
  table,
  limit,
  from,
  upper = '',
  key_type = '',
  index_position = 1,
  max_retries = 5,
  signal, // optional AbortSignal: aborts the request and retry pauses, then throws the abort reason
}) => {
  let retries_count = 0;
  let response = null;
  let retries = 0;
  let success = false;
  let args = {
    code: code,
    scope: scope,
    table: table,
    json: true,
    limit: limit,
    lower_bound: from.toString(),
  };
  if (typeof upper !== 'undefined') {
    args['upper_bound'] = upper.toString();
  }

  if (typeof key_type !== 'undefined') {
    args['key_type'] = key_type.toString();
  }

  if (typeof index_position !== 'undefined') {
    args['index_position'] = index_position;
  }

  while (retries <= max_retries && !success) {
    console.log({ args: args });
    try {
      response = await axios.post(api_url + '/v1/chain/get_table_rows', args, {
        signal: signal,
        timeout: API_TIMEOUT_MS,
      });
      success = true;
      //console.log({ response: response });
    } catch (error) {
      if (signal?.aborted) {
        // aborted by the user: don't retry, let the caller stop
        throw signal.reason;
      }
      console.log(error.toJSON());
      retries_count++;
      retries++;
      if (retries <= max_retries - 1) {
        await sleep(5000, signal);
      }
    }

    if (retries <= max_retries) {
      await sleep(250, signal);
    }
  }
  if (retries > max_retries) {
    console.log('Too many retries.');
    return { data: response?.data, success: false, retries: retries_count };
  }
  return { data: response?.data, success: true, retries: retries_count };
};
