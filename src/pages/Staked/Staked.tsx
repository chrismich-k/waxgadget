import { useState, useId, useRef, useEffect } from 'react';
import { useForm, useWatch, SubmitHandler } from 'react-hook-form';
import { fetchEosioTable, sleep, API_TIMEOUT_MS } from '@/libs/eosio.js';
import {
  checkAtomicEndpoint,
  checkWaxEndpoint,
  endpointLabel,
  pickWorkingEndpoint,
  sortEndpointNames,
} from '@/libs/endpointHealth';
import { useEndpointHealth } from '@/hooks/useEndpointHealth';
import '@/index.css';
import endpoints_json from '@/data/endpoints.json';
const endpoints: Record<string, Record<string, string>> = endpoints_json;

// preselected endpoints; if one of them is offline, the fastest working endpoint is used instead
const DEFAULT_WAX_ENDPOINT = 'EOSAmsterdam';
const DEFAULT_ATOMIC_ENDPOINT = 'AlcorExchange';

import axios from 'axios';

interface ProgressStateType {
  curNum: number;
  maxNum: number;
  waxRetries: number;
  waxErrors: number;
  atomicRetries: number;
  atomicErrors: number;
  unit: string; // current step, e.g. 'DM accounts'
  detail: string; // current item of that step, e.g. an account name
}

interface ReturnStatusType {
  success: boolean;
  retries: number;
}

const useProgress = (initial: ProgressStateType) => useState<ProgressStateType>(initial);
type UseProgressType = ReturnType<typeof useProgress>;
type ProgressType = UseProgressType[0];
type SetProgressType = UseProgressType[1];

type Inputs = {
  wax_api_endpoint: string | undefined;
  atomicassets_api_endpoint: string | undefined;
  templates: string | undefined;
  sources_select: Array<string> | undefined;
  accounts_to_exclude: string | undefined;
};

// GET an AtomicAssets list endpoint with retries; reports retries to the progress display.
// Returns the "data" array of the response, or success: false after max_retries failed attempts.
// Throws the abort reason when the signal is aborted (no retry in that case).
async function fetchAtomicList(
  url: string,
  setProgress: SetProgressType,
  signal: AbortSignal,
  max_retries = 5,
  retry_delay = 2000
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
): Promise<{ rows: any[]; success: boolean }> {
  for (let attempt = 0; attempt <= max_retries; attempt += 1) {
    try {
      const response = await axios.get(url, { signal: signal, timeout: API_TIMEOUT_MS });
      if (Array.isArray(response.data?.data)) {
        return { rows: response.data.data, success: true };
      }
      console.log('AtomicAssets API: unexpected response for ' + url);
    } catch (err: unknown) {
      if (signal.aborted) {
        throw signal.reason;
      }
      console.log('AtomicAssets API: request failed for ' + url + (err instanceof Error ? ': ' + err.message : ''));
    }
    if (attempt < max_retries) {
      setProgress((prevState: ProgressType) => ({
        ...prevState,
        atomicRetries: prevState.atomicRetries + 1,
      }));
      await sleep(retry_delay, signal);
    }
  }
  return { rows: [], success: false };
}

function reportAtomicError(setProgress: SetProgressType) {
  setProgress((prevState: ProgressType) => ({
    ...prevState,
    atomicErrors: prevState.atomicErrors + 1,
  }));
}

function parse_accounts_string(inputstring: string | undefined): Set<string> {
  const lines = (inputstring ?? '').split(',').map((s) => s.trim());
  const accounts = new Set<string>(lines);
  return accounts;
}

function is_valid_wax_name(inputstring: string) {
  return /^[a-z0-5.]{1,12}$/.test(inputstring);
}

function validate_accounts_to_exclude(inputtext: string | undefined) {
  if ((inputtext ?? '') === '') {
    return true;
  }

  const names = parse_accounts_string(inputtext);
  let valid = true;
  for (const name of names) {
    if (!is_valid_wax_name(name)) {
      valid = false;
    }
  }
  if (!valid) {
    return 'Not valid list of wax names!';
  } else {
    return true;
  }
}

interface TemplatesParseResult {
  templates: Map<string, number>; // template_id -> multiplier
  errors: string[]; // one message per invalid line
}

// Parses the template list: one "template_id [multiplier]" per line, the multiplier defaults to 1.
// Used both for form validation and for the actual run, so both always agree.
function parseTemplates(inputstring: string | undefined): TemplatesParseResult {
  const templates = new Map<string, number>();
  const first_line = new Map<string, number>();
  const errors: string[] = [];

  (inputstring ?? '').split(/\r?\n/).forEach((raw_line, index) => {
    const line_no = index + 1;
    const line = raw_line.trim();
    if (line === '') {
      return;
    }

    const parts = line.split(/\s+/);
    if (parts.length > 2) {
      errors.push(`Line ${line_no}: expected "template_id [multiplier]", got "${line}"`);
      return;
    }

    const [template_id, multi] = parts;
    if (!/^\d+$/.test(template_id)) {
      errors.push(`Line ${line_no}: template_id "${template_id}" is not a number`);
      return;
    }

    let multiplier = 1;
    if (multi !== undefined) {
      if (!/^\d+$/.test(multi) || parseInt(multi, 10) < 1) {
        errors.push(`Line ${line_no}: multiplier "${multi}" must be a whole number >= 1`);
        return;
      }
      multiplier = parseInt(multi, 10);
    }

    const previous_line = first_line.get(template_id);
    if (previous_line !== undefined) {
      errors.push(`Line ${line_no}: template ${template_id} is a duplicate (already in line ${previous_line})`);
      return;
    }

    first_line.set(template_id, line_no);
    templates.set(template_id, multiplier);
  });

  return { templates, errors };
}

function validateTemplates(inputText: string | undefined) {
  const { templates, errors } = parseTemplates(inputText);
  if (errors.length === 0) {
    return templates.size > 0 ? true : 'Please enter at least one template.';
  }

  const max_shown = 5;
  const shown = errors.slice(0, max_shown);
  if (errors.length > max_shown) {
    shown.push(`… and ${errors.length - max_shown} more`);
  }
  return 'Invalid input:\n' + shown.join('\n');
}

function getWeightedAccounts(templates: Map<string, Map<string, number>>) {
  let result_text = '';
  templates.forEach((accounts) => {
    accounts.forEach((count, account) => {
      for (let i = 0; i < count; i += 1) {
        //console.log('template:' + template + '; account:' + account)
        result_text += account + '\n';
      }
    });
  });
  //console.log(result_text)
  return result_text;
}

async function get_nc_waxdao_farms(api_url: string, signal: AbortSignal) {
  let offset = 0;
  let more = true;
  let error = false;
  let retries_count = 0;
  //let rows = [];

  const nc_types = new Set<string>(['nc.v2', 'nc.c.shared']);
  const nc_farms = new Set<string>();
  while (more === true && !error) {
    let success = false;
    let data = null;
    const max_retries = 5;
    let retries = 0;
    while (retries <= max_retries && !success) {
      ({ data, success } = await fetchEosioTable({
        api_url: api_url,
        code: 'waxdaofarmer',
        scope: 'waxdaofarmer',
        table: 'farms',
        limit: 100,
        from: offset,
        index_position: 1,
        max_retries: 0,
        signal: signal,
      }));
      if (!success) {
        retries += 1;
      }
    }
    retries_count += retries;
    if (!success || !data) {
      // give up: without the full farm list non-custodial farms can't be excluded reliably
      error = true;
      break;
    }
    more = data.more === true;
    offset = data.next_key;
    //rows = [...rows, ...data.rows];

    for (const row of data.rows) {
      if (nc_types.has(row.farmtype)) {
        //console.log("nc-farm: " + row.farmname);
        nc_farms.add(row.farmname);
      }
    }
  }

  //console.log(nc_farms);
  return { data: nc_farms, success: !error, retries: retries_count };
}

const get_owned = async (
  api_url: string,
  templates_map: Map<string | undefined, number>,
  accounts_to_exclude: Set<string>,
  templates_count: Map<string, Map<string, number>>,
  setProgress: SetProgressType,
  signal: AbortSignal,
  api_delay = 100
  //setResultList: (arg0: string) => void
) => {
  // load transfers from atomic

  // we need to query data in chunks of max <template_chunk_length> query_ids from atomic
  const template_chunk_length = 5;
  let map_chunk_counter = 0;
  let map_counter = 0;

  let template_ids_chunk: (string | undefined)[] = [];

  for (const template_id of templates_map.keys()) {
    if (map_chunk_counter === template_chunk_length - 1 || map_counter === templates_map.size - 1) {
      template_ids_chunk.push(template_id);
      console.log('chunk:');
      console.log(template_ids_chunk);

      // copy the value: the updater runs later, when map_counter may already be incremented
      const current_template = map_counter + 1;
      setProgress((prevState: ProgressType) => ({
        ...prevState,
        curNum: current_template,
        maxNum: templates_map.size,
        unit: 'Templates from all accounts',
        detail: '',
      }));

      let insert_account_count = 0;
      let insert_asset_count = 0;

      // get chunk of max <template_chunk_length> template_ids from atomicassets
      let page = 1;
      let more = true;

      while (more === true) {
        const url =
          api_url +
          '/atomicassets/v1/assets?template_id=' +
          template_ids_chunk
            .filter(function (x) {
              return x !== undefined;
            })
            .join(',') +
          '&burned=false&page=' +
          page +
          '&limit=100&order=desc&sort=asset_id';
        const { rows, success } = await fetchAtomicList(url, setProgress, signal);
        if (!success) {
          // owner list would be incomplete - abort
          reportAtomicError(setProgress);
          return { success: false };
        }

        // wait a bit, to not get blocked
        await sleep(api_delay, signal);

        if (rows.length > 0) {
          page += 1;
          for (const asset of rows) {
            // save account
            const template_id = asset.template?.template_id;
            const owner = asset.owner;

            if (!accounts_to_exclude.has(owner)) {
              // don't count if in excluded accounts
              // (don't rely on atomicassets filter)
              const increment = templates_map.get(template_id) ?? 0;
              if (!templates_count.has(template_id)) {
                templates_count.set(template_id, new Map<string, number>());
              }
              if (!templates_count.get(template_id)?.has(owner)) {
                templates_count.get(template_id)?.set(owner, increment);
                insert_asset_count += 1;
              } else {
                templates_count
                  .get(template_id)
                  ?.set(owner, (templates_count.get(template_id)?.get(owner) ?? 0) + increment);
                insert_asset_count += 1;
                insert_account_count += 1;
              }
            }
          }
          //rows = [...rows, ...data.data];
        } else {
          more = false;
        }
      }
      console.log('insert_account_count:');
      console.log(insert_account_count);
      console.log('insert_asset_count:');
      console.log(insert_asset_count);

      // finish processing chunk
      map_counter += 1;
      map_chunk_counter = 0;
      template_ids_chunk = [];
    } else {
      // only add next template to chunk
      template_ids_chunk.push(template_id);
      map_counter += 1;
      map_chunk_counter += 1;
    }
  }
  //console.log('got atomicassets owner data for ' + assets.size + ' assets')

  return { success: true };
};

const get_transfers_to = async (
  api_url: string,
  to_account: string,
  accounts_to_exclude: Set<string>,
  templates_map: Map<string | undefined, number>,
  setProgress: SetProgressType,
  unit_name: string,
  signal: AbortSignal
) => {
  // load transfers from atomic
  const assets = new Map<string, string>();
  const accounts = new Set<string>();

  // we need to query data in chunks of max <template_chunk_length> query_ids from atomic
  const template_chunk_length = 5;
  let map_chunk_counter = 0;
  let map_counter = 0;

  let template_ids_chunk: (string | undefined)[] = [];

  for (const template_id of templates_map.keys()) {
    if (map_chunk_counter === template_chunk_length - 1 || map_counter === templates_map.size - 1) {
      template_ids_chunk.push(template_id);
      console.log('chunk:');
      console.log(template_ids_chunk);

      // copy the value: the updater runs later, when map_counter may already be incremented
      const current_template = map_counter + 1;
      setProgress((prevState: ProgressType) => ({
        ...prevState,
        curNum: current_template,
        maxNum: templates_map.size,
        unit: 'Templates for ' + unit_name + ' from atomic API',
        detail: '',
      }));

      let insert_account_count = 0;
      let insert_asset_count = 0;

      // get chunk of max <template_chunk_length> template_ids from atomicassets
      let page = 1;
      let more = true;

      while (more === true) {
        const url =
          api_url +
          '/atomicassets/v1/transfers?recipient=' +
          to_account +
          '&template_id=' +
          template_ids_chunk
            .filter(function (x) {
              return x !== undefined;
            })
            .join(',') +
          '&page=' +
          page +
          '&limit=100&order=desc&sort=created';
        const { rows, success } = await fetchAtomicList(url, setProgress, signal);
        if (!success) {
          // sender list would be incomplete - abort
          reportAtomicError(setProgress);
          return { assets: assets, accounts: accounts, success: false };
        }

        console.log('data.data:');
        console.log(rows);

        if (rows.length > 0) {
          page += 1;
          for (const transfer of rows) {
            // save account
            if (!accounts.has(transfer.sender_name) && !accounts_to_exclude.has(transfer.sender_name)) {
              accounts.add(transfer.sender_name);
              insert_account_count += 1;
            }
            for (const asset of transfer.assets) {
              if (!accounts_to_exclude.has(transfer.sender_name)) {
                assets.set(asset.asset_id.toString(), asset.template.template_id);
                insert_asset_count += 1;
              }
            }
          }
          //rows = [...rows, ...data.data];
        } else {
          more = false;
        }
      }
      console.log('insert_account_count:');
      console.log(insert_account_count);
      console.log('insert_asset_count:');
      console.log(insert_asset_count);

      // finish processing chunk
      map_counter += 1;
      map_chunk_counter = 0;
      template_ids_chunk = [];
    } else {
      // only add next template to chunk
      template_ids_chunk.push(template_id);
      map_counter += 1;
      map_chunk_counter += 1;
    }
  }

  console.log('got atomicassets data for ' + assets.size + ' assets');

  return { assets: assets, accounts: accounts, success: true };
};

// A staking contract that keeps the staked assets in a table scoped by the staker's account.
interface PerAccountStakingTable {
  contract: string; // e.g. 'wombatmaster'
  table: string; // e.g. 'staked'
  unitName: string; // shown in the progress display, e.g. 'DM accounts'
  // template id of a table row, or undefined if unknown
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  templateOf: (row: any) => string | undefined;
}

// Reads the staked assets of every account from a per-account scoped staking table
// and adds the matching templates (times their multiplier) to templates_count.
const get_staked_per_account = async (
  api_url: string,
  staking: PerAccountStakingTable,
  templates_map: Map<string | undefined, number>,
  accounts: Set<string>,
  templates_count: Map<string, Map<string, number>>,
  setProgress: SetProgressType,
  signal: AbortSignal
): Promise<ReturnStatusType> => {
  let error = false;
  let retries_count = 0;

  setProgress((prevState: ProgressType) => ({
    ...prevState,
    curNum: 1,
    maxNum: accounts.size,
    unit: staking.unitName,
    detail: '',
  }));

  // load staked assets from wax tables
  let ac_count = 1;
  for (const wax_account of accounts) {
    // copy the value: the updater runs later, after ac_count has been incremented
    const current_account = ac_count;
    setProgress((prevState: ProgressType) => ({
      ...prevState,
      curNum: current_account,
      unit: staking.unitName,
      detail: wax_account,
    }));

    ac_count += 1;
    let offset = 0;
    let more = true;
    let data = null;
    while (more === true && !error) {
      let next_offset = 0;
      let processed_assets = 0;
      let success = false;

      //console.log("more: " + more + "; error: " + error + "; wax_account: " + wax_account + "; offset: " + offset)

      let retries = 0;
      const max_retries = 5;
      while (retries <= max_retries && !success) {
        //console.log("retries: " + retries);
        //console.log("wax_account: " + wax_account);
        //console.log("from: " + offset);

        ({ data, success } = await fetchEosioTable({
          api_url: api_url,
          code: staking.contract,
          scope: '' + wax_account,
          table: staking.table,
          limit: 100,
          from: offset,
          index_position: 1,
          max_retries: 0,
          signal: signal,
        }));

        //console.log("data: " + JSON.stringify(data, null, '\t'));

        if (!success) {
          setProgress((prevState: ProgressType) => ({
            ...prevState,
            waxRetries: prevState.waxRetries + 1,
          }));
          console.log('unsuccessful');
          retries += 1;
          await sleep(1000, signal);
        } else {
          //console.log("success - data: " + JSON.stringify(data, null, '\t'));
        }
      }
      retries_count += retries;
      if (!success || !data) {
        // results for this and all following accounts would be incomplete - abort
        console.log(staking.contract + ': failed to load staked rows for ' + wax_account + '; offset: ' + offset);
        error = true;
        setProgress((prevState: ProgressType) => ({
          ...prevState,
          waxErrors: prevState.waxErrors + 1,
        }));
        break;
      }
      more = data.more === true;
      if (more) {
        next_offset = data.next_key;

        //console.log("new offset: " + offset)
      }
      //rows = [...rows, ...data.rows];

      // save number templates for account
      try {
        //console.log("try");

        for (const asset of data.rows ?? []) {
          //console.log("asset: " + JSON.stringify(asset, null, '\t'));

          const template_id = staking.templateOf(asset) ?? '';
          if (templates_map.has(template_id)) {
            const increment = templates_map.get(template_id) ?? 0;
            if (!templates_count.has(template_id)) {
              templates_count.set(template_id, new Map<string, number>());
            }
            if (!templates_count.get(template_id)?.has(wax_account)) {
              templates_count.get(template_id)?.set(wax_account, increment);
            } else {
              templates_count
                .get(template_id)
                ?.set(wax_account, (templates_count.get(template_id)?.get(wax_account) ?? 0) + increment);
            }
          }
          processed_assets += 1;
        }

        console.log('processed ' + processed_assets + ' assets for ' + wax_account + '; offset: ' + offset);
      } catch (err: unknown) {
        if (err instanceof Error) {
          console.log('error: ' + err.message);
        }
      }

      data = null;
      offset = next_offset;

      //await(sleep(1000));
    }
    if (error) {
      break;
    }
  }
  return { success: !error, retries: retries_count };
};

const get_staked_waxdaofarmer = async (
  api_url: string,
  templates_map: Map<string | undefined, number>,
  assets: Map<string, string>,
  accounts: Set<string>,
  templates_count: Map<string, Map<string, number>>,
  nc_waxdao_farms: Set<string>,
  setProgress: SetProgressType,
  signal: AbortSignal
): Promise<ReturnStatusType> => {
  setProgress((prevState: ProgressType) => ({
    ...prevState,
    curNum: 1,
    maxNum: accounts.size,
    unit: 'WaxDAO accounts',
    detail: '',
  }));
  const stakebackup_limit = 1000;
  let error = false;
  let retries_count = 0;

  // load staked assets from wax tables
  let ac_count = 1;
  for (const wax_account of accounts) {
    // copy the value: the updater runs later, after ac_count has been incremented
    const current_account = ac_count;
    setProgress((prevState: ProgressType) => ({
      ...prevState,
      curNum: current_account,
      detail: wax_account,
    }));

    //console.log("wax_account: " + wax_account);
    //console.log(wax_account);

    ac_count += 1;
    const { data, success, retries } = await fetchEosioTable({
      api_url: api_url,
      code: 'waxdaofarmer',
      scope: 'waxdaofarmer',
      table: 'stakebackup',
      // all rows of one account share the same secondary key, so paging via
      // next_key is not reliable - fetch everything at once instead
      limit: stakebackup_limit,
      from: '' + wax_account,
      upper: '' + wax_account,
      index_position: 2,
      key_type: 'name',
      signal: signal,
    });

    retries_count += retries;
    if (retries > 0) {
      setProgress((prevState: ProgressType) => ({
        ...prevState,
        waxRetries: prevState.waxRetries + retries,
      }));
    }

    if (!success || !data) {
      console.log('waxdaofarmer: failed to load stakebackup rows for ' + wax_account);
      error = true;
      setProgress((prevState: ProgressType) => ({
        ...prevState,
        waxErrors: prevState.waxErrors + 1,
      }));
      break;
    }

    if (data.more === true) {
      // result would be truncated - don't silently count only part of the stakes
      console.log(
        'waxdaofarmer: more than ' + stakebackup_limit + ' stakebackup rows for ' + wax_account + ', aborting'
      );
      error = true;
      setProgress((prevState: ProgressType) => ({
        ...prevState,
        waxErrors: prevState.waxErrors + 1,
      }));
      break;
    }

    // save number of templates for account
    for (const farm of data.rows ?? []) {
      if (!nc_waxdao_farms.has(farm.farmname)) {
        // skip non-custodial farms
        for (const asset_id of farm.assets) {
          const template_id = assets.get(asset_id) ?? '';
          if (templates_map.has(template_id)) {
            const increment = templates_map.get(template_id) ?? 0;
            if (!templates_count.has(template_id)) {
              templates_count.set(template_id, new Map<string, number>());
            }
            if (!templates_count.get(template_id)?.has(wax_account)) {
              templates_count.get(template_id)?.set(wax_account, increment);
            } else {
              templates_count
                .get(template_id)
                ?.set(wax_account, (templates_count.get(template_id)?.get(wax_account) ?? 0) + increment);
            }
          }
        }
      }
    }
  }
  return { success: !error, retries: retries_count };
};

const Staked = () => {
  const [progress, setProgress] = useProgress({
    curNum: 0,
    maxNum: 0,
    waxRetries: 0,
    waxErrors: 0,
    atomicRetries: 0,
    atomicErrors: 0,
    unit: '',
    detail: '',
  });
  const [weightedAccountList, setWeightedAccountList] = useState('');
  const resultTextId = useId();
  const sourceTextId = useId();
  const [isCopied, setIsCopied] = useState(false);

  const handleCopyClick = () => {
    navigator.clipboard
      .writeText(weightedAccountList)
      .then(() => {
        setIsCopied(true);
        setTimeout(() => {
          setIsCopied(false);
        }, 1500);
      })
      .catch((err) => {
        console.log(err);
      });
  };

  const {
    register,
    handleSubmit,
    setValue,
    getValues,
    control,
    formState: { errors, isSubmitting },
  } = useForm<Inputs>({
    defaultValues: {
      // without a default, react-hook-form reports an unchecked checkbox group as false instead of []
      sources_select: [],
      wax_api_endpoint: DEFAULT_WAX_ENDPOINT,
      atomicassets_api_endpoint: DEFAULT_ATOMIC_ENDPOINT,
    },
  });

  // check which API endpoints work (on start and on "Check again")
  const waxHealth = useEndpointHealth(endpoints.api_https2, checkWaxEndpoint);
  const atomicHealth = useEndpointHealth(endpoints.atomic_https, checkAtomicEndpoint);

  // when the selected endpoint turns out to be offline, switch to a working one
  useEffect(() => {
    const current = getValues('wax_api_endpoint') ?? '';
    if (waxHealth.statuses[current]?.state !== 'online' && waxHealth.statuses[current]?.state !== 'checking') {
      const next = pickWorkingEndpoint(waxHealth.statuses, DEFAULT_WAX_ENDPOINT);
      if (next) {
        setValue('wax_api_endpoint', next);
      }
    }
  }, [waxHealth.statuses, getValues, setValue]);

  useEffect(() => {
    const current = getValues('atomicassets_api_endpoint') ?? '';
    if (atomicHealth.statuses[current]?.state !== 'online' && atomicHealth.statuses[current]?.state !== 'checking') {
      const next = pickWorkingEndpoint(atomicHealth.statuses, DEFAULT_ATOMIC_ENDPOINT);
      if (next) {
        setValue('atomicassets_api_endpoint', next);
      }
    }
  }, [atomicHealth.statuses, getValues, setValue]);

  // submit needs a working endpoint for every API the selected sources use
  const [selectedSources, selectedWax, selectedAtomic] = useWatch({
    control,
    name: ['sources_select', 'wax_api_endpoint', 'atomicassets_api_endpoint'],
  });
  const sources: string[] = Array.isArray(selectedSources) ? selectedSources : [];
  const needsWax = sources.some(
    (source) => source === 'wombatmaster' || source === 'waxdaofarmer' || source === 'pepperstake'
  );
  const waxReady = waxHealth.statuses[selectedWax ?? '']?.state === 'online';
  const atomicReady = atomicHealth.statuses[selectedAtomic ?? '']?.state === 'online';
  const endpointsReady = (!needsWax || waxReady) && atomicReady;

  const describeEndpointProblem = (health: typeof waxHealth, ready: boolean, apiName: string) => {
    if (ready) {
      return undefined;
    }
    if (health.isScanning) {
      return `Checking ${apiName} API endpoints…`;
    }
    if (health.onlineCount === 0) {
      return `No working ${apiName} API endpoint found - try "Check again" later.`;
    }
    return `Please select a working ${apiName} API endpoint.`;
  };
  const endpointProblem =
    (needsWax ? describeEndpointProblem(waxHealth, waxReady, 'WAX') : undefined) ??
    describeEndpointProblem(atomicHealth, atomicReady, 'AtomicAssets');

  const handleRecheckClick = () => {
    waxHealth.rescan();
    atomicHealth.rescan();
  };

  // controller of the currently running query, null when idle
  const abortControllerRef = useRef<AbortController | null>(null);
  const [wasAborted, setWasAborted] = useState(false);

  // stop a running query when the component goes away
  useEffect(() => {
    return () => abortControllerRef.current?.abort();
  }, []);

  const handleAbortClick = () => {
    abortControllerRef.current?.abort();
  };

  const onSubmit: SubmitHandler<Inputs> = async (data) => {
    const controller = new AbortController();
    abortControllerRef.current = controller;
    setWasAborted(false);
    // never show the result of a previous run while (or after aborting) a new one
    setWeightedAccountList('');

    try {
      await runQueries(data, controller.signal);
    } catch (err: unknown) {
      if (!controller.signal.aborted) {
        throw err;
      }
      // aborted by the user: intentionally no (partial) result
      console.log('query aborted by user');
      setWasAborted(true);
    } finally {
      abortControllerRef.current = null;
    }
  };

  // Runs all selected queries and sets the weighted account list.
  // Throws the abort reason when the signal is aborted.
  const runQueries = async (data: Inputs, signal: AbortSignal) => {
    console.log({ data: data });
    const { templates: templates_map } = parseTemplates(data.templates);
    const templates_count = new Map<string, Map<string, number>>();
    let wax_error = false;
    let aa_error = false;
    //let aa_retries = 0

    setProgress({
      curNum: 0,
      maxNum: 0,
      waxRetries: 0,
      waxErrors: 0,
      atomicRetries: 0,
      atomicErrors: 0,
      unit: '',
      detail: '',
    });

    // add waxdao and wombatmaster to excluded account names
    const accounts_to_exclude = parse_accounts_string(data.accounts_to_exclude);
    accounts_to_exclude.add('wombatmaster');
    accounts_to_exclude.add('waxdaofarmer');
    accounts_to_exclude.add('pepperstake');

    if (data.sources_select?.includes('wombatmaster') && !wax_error && !aa_error) {
      // Staked in Wombat Dungeon Master contract "wombatmaster"
      const {
        assets: assets_wombatmaster,
        accounts: accounts_wombatmaster,
        success: aa_success,
      } = await get_transfers_to(
        endpoints.atomic_https[data.atomicassets_api_endpoint ?? ''],
        'wombatmaster',
        accounts_to_exclude,
        templates_map,
        setProgress,
        'Dungeon Master',
        signal
      );
      aa_error = aa_error || !aa_success;

      // with an incomplete list of senders the staked lookup would be incomplete - skip
      if (aa_success) {
        const { success } = await get_staked_per_account(
          endpoints.api_https2[data.wax_api_endpoint ?? ''],
          {
            contract: 'wombatmaster',
            table: 'staked',
            unitName: 'DM accounts',
            // the staked table has no template id - look it up from the transferred assets
            templateOf: (row) => assets_wombatmaster.get(String(row.asset_id)),
          },
          templates_map,
          accounts_wombatmaster,
          templates_count,
          setProgress,
          signal
        );
        wax_error = wax_error || !success;
      }

      /*console.log('assets_wombatmaster:');
      console.log(assets_wombatmaster);
      console.log('accounts_wombatmaster:');
      console.log(accounts_wombatmaster);
      console.log('templates_count_wombatmaster:');
      console.log(templates_count_wombatmaster);*/
    }

    if (data.sources_select?.includes('pepperstake') && !wax_error && !aa_error) {
      // Staked in the pepperstake contract (no longer active, but still holds staked assets)
      const { accounts: accounts_pepperstake, success: aa_success } = await get_transfers_to(
        endpoints.atomic_https[data.atomicassets_api_endpoint ?? ''],
        'pepperstake',
        accounts_to_exclude,
        templates_map,
        setProgress,
        'pepperstake',
        signal
      );
      aa_error = aa_error || !aa_success;

      // with an incomplete list of senders the staked lookup would be incomplete - skip
      if (aa_success) {
        const { success } = await get_staked_per_account(
          endpoints.api_https2[data.wax_api_endpoint ?? ''],
          {
            contract: 'pepperstake',
            table: 'stakedassets',
            unitName: 'pepperstake accounts',
            // stakedassets rows contain the template id directly
            templateOf: (row) => String(row.template_id),
          },
          templates_map,
          accounts_pepperstake,
          templates_count,
          setProgress,
          signal
        );
        wax_error = wax_error || !success;
      }
    }

    if (data.sources_select?.includes('waxdaofarmer') && !wax_error && !aa_error) {
      // Staked in WaxDAO contract "waxdaofarmer"

      // get non-custodial farms, in later step they need to be excluded
      const {
        data: nc_waxdao_farms,
        success: nc_success,
        retries: nc_retries,
      } = await get_nc_waxdao_farms(endpoints.api_https2[data.wax_api_endpoint ?? ''], signal);
      wax_error = wax_error || !nc_success;
      setProgress((prevState: ProgressType) => ({
        ...prevState,
        waxRetries: prevState.waxRetries + nc_retries,
        waxErrors: prevState.waxErrors + (nc_success ? 0 : 1),
      }));

      // without the complete farm list, non-custodial farms can't be excluded - skip
      if (nc_success) {
        const {
          assets: assets_waxdaofarmer,
          accounts: accounts_waxdaofarmer,
          success: aa_success,
        } = await get_transfers_to(
          endpoints.atomic_https[data.atomicassets_api_endpoint ?? ''],
          'waxdaofarmer',
          accounts_to_exclude,
          templates_map,
          setProgress,
          'WaxDAO',
          signal
        );
        aa_error = aa_error || !aa_success;

        // with an incomplete list of senders the staked lookup would be incomplete - skip
        if (aa_success) {
          const { success } = await get_staked_waxdaofarmer(
            endpoints.api_https2[data.wax_api_endpoint ?? ''],
            templates_map,
            assets_waxdaofarmer,
            accounts_waxdaofarmer,
            templates_count,
            nc_waxdao_farms,
            setProgress,
            signal
          );
          wax_error = wax_error || !success;
        }
      }

      /* console.log('assets_waxdaofarmer:');
      console.log(assets_waxdaofarmer);
      console.log('accounts_waxdaofarmer:');
      console.log(accounts_waxdaofarmer);
      console.log('templates_count_waxdaofarmer:');
      console.log(templates_count_waxdaofarmer); */
    }

    if (data.sources_select?.includes('account') && !wax_error && !aa_error) {
      // assets in any account, except wombatmaster, waxadao and optional excluded
      await get_owned(
        endpoints.atomic_https[data.atomicassets_api_endpoint ?? ''],
        templates_map,
        accounts_to_exclude,
        templates_count,
        setProgress,
        signal
      );
    }

    const weighted_account_list = getWeightedAccounts(templates_count);
    setWeightedAccountList(weighted_account_list);

    //console.log('weighted_account_list:')
    //console.log(weighted_account_list)
  };

  const progressPercent = progress.maxNum > 0 ? Math.min(100, (progress.curNum / progress.maxNum) * 100) : 0;
  // retries/errors of the running query, shown next to the current item
  const apiIssues = [
    progress.waxErrors > 0 ? `WAX errors: ${progress.waxErrors}` : '',
    progress.waxRetries > 0 ? `WAX retries: ${progress.waxRetries}` : '',
    progress.atomicErrors > 0 ? `AtomicAssets errors: ${progress.atomicErrors}` : '',
    progress.atomicRetries > 0 ? `AtomicAssets retries: ${progress.atomicRetries}` : '',
  ]
    .filter(Boolean)
    .join(' · ');
  const idleMessage = wasAborted ? 'Aborted - no result was produced.' : (endpointProblem ?? '');

  let wax_error = '';
  if (progress.waxRetries > 0) {
    wax_error = 'WAX API: ' + progress.waxRetries.toString() + 'x Retries';
  }
  if (progress.waxErrors > 0) {
    wax_error = 'WAX API: ERROR!';
  }

  let aa_error = '';
  if (progress.atomicRetries > 0) {
    aa_error = 'AtomicAssets API: ' + progress.atomicRetries.toString() + 'x Retries';
  }
  if (progress.atomicErrors > 0) {
    aa_error = 'AtomicAssets API: ERROR!';
  }

  return (
    <div className="m-4 flex h-screen items-center">
      <div className="mx-auto w-full max-w-2xl space-y-4">
        <form className="space-y-2" onSubmit={(event) => void handleSubmit(onSubmit)(event)}>
          <div className="flex w-full flex-wrap gap-x-4 gap-y-1">
            <label className="whitespace-nowrap">
              <input
                {...register('sources_select', {
                  required: true,
                })}
                name="sources_select"
                value="wombatmaster"
                type="checkbox"
                className="mr-1"
              />
              wombatmaster
            </label>

            <label className="whitespace-nowrap">
              <input
                {...register('sources_select', {
                  required: true,
                })}
                name="sources_select"
                value="waxdaofarmer"
                type="checkbox"
                className="mr-1"
              />
              waxdaofarmer
            </label>

            <label className="whitespace-nowrap">
              <input
                {...register('sources_select', {
                  required: true,
                })}
                name="sources_select"
                value="pepperstake"
                type="checkbox"
                className="mr-1"
              />
              pepperstake
            </label>

            <label className="whitespace-nowrap">
              <input
                {...register('sources_select', {
                  required: true,
                })}
                name="sources_select"
                value="account"
                type="checkbox"
                className="mr-1"
              />
              wax account
            </label>
          </div>

          <div>
            <label htmlFor={sourceTextId} className="block text-sm font-medium leading-6 text-gray-900">
              list of templates:
            </label>
            <textarea
              id={sourceTextId}
              placeholder={'template_id multiplier\n(one per line, multiplier optional, default 1)'}
              {...register('templates', {
                required: 'Please enter at least one template.',
                validate: validateTemplates,
              })}
              rows={6}
              className="block w-full rounded-md border-0 py-1.5 text-gray-900 shadow-xs ring-1 ring-inset ring-gray-300 placeholder:text-gray-400 focus:ring-2 focus:ring-inset focus:ring-indigo-600 sm:text-sm sm:leading-6"
            />
            {errors.templates && (
              <div role="alert" className="mt-1 whitespace-pre-line text-sm text-red-600">
                {errors.templates.message}
              </div>
            )}
          </div>

          <details>
            <summary>optional settings</summary>
            <div>
              <label htmlFor="accounts_to_exclude" className="block text-sm font-medium leading-6 text-gray-900">
                accounts to exclude, comma separated:
              </label>
              <input
                {...register('accounts_to_exclude', {
                  validate: validate_accounts_to_exclude,
                })}
                id="accounts_to_exclude"
                type="text"
                className="block w-full rounded-md border-0 py-1.5 text-gray-900 shadow-xs ring-1 ring-inset ring-gray-300 placeholder:text-gray-400 focus:ring-2 focus:ring-inset focus:ring-indigo-600 sm:text-sm sm:leading-6"
              />
              {errors.accounts_to_exclude && <div>{errors.accounts_to_exclude.message}</div>}
            </div>

            <div className="flex flex-row space-x-4 mb-2">
              <div className="basis-1/2 flex items-center justify-start">
                <label htmlFor="select_wax_api" className="text-sm font-medium text-gray-900">
                  WAX API endpoint:
                </label>
              </div>
              <div className="basis-1/2">
                <select
                  {...register('wax_api_endpoint')}
                  id="select_wax_api"
                  className="w-full text-sm font-medium bg-transparent border-0 border-b-2 focus:outline-hidden focus:ring-0 focus:border-0 focus:border-b-2"
                >
                  {sortEndpointNames(waxHealth.statuses).map((name) => (
                    <option key={name} value={name} disabled={waxHealth.statuses[name].state !== 'online'}>
                      {endpointLabel(name, waxHealth.statuses[name])}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="flex flex-row space-x-4">
              <div className="basis-1/2 inline-block flex items-center justify-start">
                <label htmlFor="select_atomicassets_api" className="text-sm font-medium text-gray-900">
                  AtomicAssets API endpoint:
                </label>
              </div>
              <div className="basis-1/2">
                <select
                  {...register('atomicassets_api_endpoint')}
                  id="select_atomicassets_api"
                  className="w-full text-sm font-medium bg-transparent border-0 border-b-2 focus:outline-hidden focus:ring-0 "
                >
                  {sortEndpointNames(atomicHealth.statuses).map((name) => (
                    <option key={name} value={name} disabled={atomicHealth.statuses[name].state !== 'online'}>
                      {endpointLabel(name, atomicHealth.statuses[name])}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="mt-2 flex items-center justify-between space-x-4 text-xs text-gray-500">
              <span>
                WAX: {waxHealth.isScanning ? 'checking…' : `${waxHealth.onlineCount}/${waxHealth.totalCount} online`}
                {' · '}
                AtomicAssets:{' '}
                {atomicHealth.isScanning
                  ? 'checking…'
                  : `${atomicHealth.onlineCount}/${atomicHealth.totalCount} online`}
              </span>
              <button
                type="button"
                onClick={handleRecheckClick}
                disabled={isSubmitting || waxHealth.isScanning || atomicHealth.isScanning}
                className="rounded-md px-2 py-1 font-semibold text-gray-700 ring-1 ring-inset ring-gray-300 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50"
              >
                Check again
              </button>
            </div>
          </details>

          {isSubmitting ? (
            // separate key, so React creates a new element instead of turning the submit button into this one
            <button
              key="abort"
              type="button"
              onClick={handleAbortClick}
              className="w-full rounded-md bg-red-50 px-2.5 py-1.5 text-sm font-semibold text-red-700 shadow-xs ring-1 ring-inset ring-red-300 hover:bg-red-100"
            >
              Abort
            </button>
          ) : (
            <button
              key="submit"
              type="submit"
              disabled={!endpointsReady}
              className="w-full rounded-md bg-white px-2.5 py-1.5 text-sm font-semibold text-gray-900 shadow-xs ring-1 ring-inset ring-gray-300 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50"
            >
              Submit
            </button>
          )}
        </form>

        {/* fixed height, so the layout doesn't jump between idle and running */}
        <div
          className="my-5 flex min-h-19 flex-col justify-center border-t border-b border-blue-500 bg-blue-100 px-4 py-3 text-blue-700"
          role="status"
        >
          {isSubmitting ? (
            <div className="space-y-1">
              <div className="flex items-baseline justify-between gap-4 text-sm">
                <span className="min-w-0 truncate" title={progress.unit}>
                  {progress.unit || 'Starting…'}
                </span>
                <span className="shrink-0 tabular-nums">
                  {progress.maxNum > 0 ? `${progress.curNum} / ${progress.maxNum}` : ''}
                </span>
              </div>
              <div
                className="h-1.5 w-full overflow-hidden rounded-full bg-blue-200"
                role="progressbar"
                aria-label={progress.unit}
                aria-valuemin={0}
                aria-valuemax={progress.maxNum}
                aria-valuenow={progress.curNum}
              >
                <div
                  className="h-full rounded-full bg-blue-600 transition-[width]"
                  style={{ width: `${progressPercent}%` }}
                />
              </div>
              <div className="flex items-baseline justify-between gap-4 text-xs">
                <span className="min-w-0 truncate" title={progress.detail}>
                  {progress.detail || '\u00a0'}
                </span>
                {apiIssues && <span className="shrink-0 tabular-nums">{apiIssues}</span>}
              </div>
            </div>
          ) : (
            <p className="truncate text-sm" title={idleMessage}>
              {idleMessage || '\u00a0'}
            </p>
          )}
        </div>
        <div className="mx-auto space-y-2">
          <div>
            <label htmlFor={resultTextId} className="block text-sm font-medium leading-6 text-gray-900">
              results ({(weightedAccountList?.split(/\r\n|\r|\n/).length ?? 0) - 1}) {wax_error} {aa_error}:
            </label>
            <textarea
              id={resultTextId}
              value={weightedAccountList}
              readOnly={true}
              disabled
              className="block w-full rounded-md border-0 py-1.5 text-gray-900 shadow-xs ring-1 ring-inset ring-gray-300 placeholder:text-gray-400 focus:ring-2 focus:ring-inset focus:ring-indigo-600 sm:text-sm sm:leading-6"
            />
          </div>
          <button
            onClick={handleCopyClick}
            className="w-full rounded-md bg-white px-2.5 py-1.5 text-sm font-semibold text-gray-900 shadow-xs ring-1 ring-inset ring-gray-300 hover:bg-gray-50"
          >
            <span>{isCopied ? 'Copied!' : 'Copy'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};

export default Staked;
