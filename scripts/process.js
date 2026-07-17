import http from 'k6/http'
import { check, sleep } from 'k6'
import { Counter } from 'k6/metrics'
import encoding from 'k6/encoding'
import { uuidv4 } from 'https://jslib.k6.io/k6-utils/1.4.0/index.js'
import { SharedArray } from 'k6/data'
import { scenario } from 'k6/execution'
import { textSummary } from 'https://jslib.k6.io/k6-summary/0.0.2/index.js'
import { htmlReport } from 'https://raw.githubusercontent.com/benc-uk/k6-reporter/main/dist/bundle.js'
import { randomItem } from 'https://jslib.k6.io/k6-utils/1.2.0/index.js'
import { importPrivateKey, getHeaders, generateMPANCore } from './helpers.js'

// This function runs once before the test starts
export function setup () {
  return { startTime: new Date().toISOString() } // Capture start time
}

export let error502Count = new Counter('errors_502')
export let error503Count = new Counter('errors_503')
export let error504Count = new Counter('errors_504')
export let statusCodeCounterErrors = new Counter('status_codes_errors')
export let requestCount = new Counter('my_http_requests')
export let tst1rRequestcount = new Counter('message_count_tst1r')
export let tst1ridno4Requestcount = new Counter('message_count_tst1ridno4')
export let tst1ridno5Requestcount = new Counter('message_count_tst1ridno5')
export let tst1rlocus44Requestcount = new Counter('message_count_tst1rlocus44')
export let tst1rlocus45Requestcount = new Counter('message_count_tst1rlocus45')
export let tst2rRequestcount = new Counter('message_count_tst2r')
export let tst3pRequestcount = new Counter('message_count_tst3p')
export let tst4pRequestcount = new Counter('message_count_tst4p')
export let tst5pRequestcount = new Counter('message_count_tst5p')
export let tst6pRequestcount = new Counter('message_count_tst6p')

// Load configuration from config.json
const config = new SharedArray('config', function () {
  return [JSON.parse(open(`/config/config.json`, 'r'))]
})[0] // we return an array with one element, so access it via [0]

if (!config) {
  throw new Error(`Failed to open file: config file`)
}

const cert = open(`/certs/cert.pem`) // Read certificate file
const key = open(`/certs/key.pem`) // Read private key file

// Precompute static values to avoid redundant processing inside loops
const base64EncodedCert = encoding.b64encode(cert)
const privateKey = await importPrivateKey(key)

const data = new SharedArray('reqs', function () {
  const file = JSON.parse(open(`/data/IFs/filelist.json`, 'r'))

  const requests = []

  file.forEach(filePath => {
    requests.push(JSON.parse(open(`/data/IFs/${filePath}`))[0])
  })

  return requests
})

// Extract the MPID name from the scenario (e.g., "process_average_multi_tst1r" => "TST1R")
function extractMpidFromScenarioName (scenarioName) {
  const firstUnderscoreIndex = scenarioName.indexOf('_')
  if (firstUnderscoreIndex === -1) {
    return null // no underscore found, can't extract MPID
  }
  // Return everything after the first underscore, uppercased
  return scenarioName.substring(firstUnderscoreIndex + 1).toUpperCase()
}

// Use CLOUDTESTNAME environment variable as scenario selector
const testGroupName = (__ENV.CLOUDTESTNAME_PROCESS || '').toLowerCase()
// How many messages to send per request
// Default to 1 if not set, or parse from environment variable
const messagesPerRequest = parseInt(__ENV.MESSAGES_PER_REQUEST || '1', 10)

let activeScenarios = {}
let thresholds = {}

for (const scenarioGroup of config.optionsPerScenario) {
  const groupName = scenarioGroup.name.toLowerCase()

  if (groupName === testGroupName) {
    // How many MPIDs in this group
    const mpids = scenarioGroup.mpids
    const numMpids = mpids.length

    // Params for this group
    const {
      executor,
      duration,
      minVus,
      maxVus,
      targetRequests,
      startRate,
      stages,
      timeUnit
    } = scenarioGroup.params

    // Calculate per MPID rate (split targetRequests evenly)
    const perMpidTargetRequests = Math.ceil(targetRequests / numMpids)
    if (__ENV.DEBUGGING === 'true') {
      if (targetRequests % numMpids !== 0) {
        console.warn(
          `targetRequests (${targetRequests}) not evenly divisible by numMpids (${numMpids}). Using floor: ${perMpidTargetRequests}`
        )
      }
    }

    // For each MPID, create a scenario entry
    for (const mpid of mpids) {
      // Optionally, you can verify mpid is included in config.mpidDetails
      const mpidDetails = config.mpidDetails.find(m => m.name === mpid)
      if (!mpidDetails || !mpidDetails.include) continue

      const scenarioName = `${groupName}_${mpid.toLowerCase()}`

      if (executor === 'constant-arrival-rate') {
        activeScenarios[scenarioName] = {
          executor: executor,
          duration: duration,
          preAllocatedVUs: minVus,
          maxVUs: maxVus,
          rate: perMpidTargetRequests,
          // startRate: startRate,
          // vus: 50,
          // iterations: 180000, // enough to cover 1h (50 vus * 1 req/s * 3600s)
          // maxDuration: '1h',
          // stages: stages,
          timeUnit: duration, // e.g. "1h"
          gracefulStop: '30s'
        }
      } else if (executor === 'ramping-arrival-rate') {
        activeScenarios[scenarioName] = {
          executor: executor,
          // duration: duration,
          preAllocatedVUs: minVus,
          maxVUs: maxVus,
          // rate: perMpidTargetRequests,
          startRate: startRate,
          // vus: 50,
          // iterations: 180000, // enough to cover 1h (50 vus * 1 req/s * 3600s)
          // maxDuration: '1h',
          stages: stages,
          timeUnit: '1s', // e.g. "1h"
          gracefulStop: '30s'
        }
      }
    }
    // 🔥 Add thresholds globally (no tagging necessary)
    if (scenarioGroup.thresholds) {
      for (const [metric, rules] of Object.entries(scenarioGroup.thresholds)) {
        if (!thresholds[metric]) {
          thresholds[metric] = []
        }
        thresholds[metric].push(...rules)
      }
    }
  }
}

// Export k6 options with your scenarios and cloud config
export const options = {
  scenarios: activeScenarios,
  thresholds,
  tlsAuth: [
    {
      cert: cert,
      key: key
    }
  ],
  cloud: {
    distribution: {
      distributionLabel1: { loadZone: 'amazon:gb:london', percent: 10 },
      distributionLabel2: { loadZone: 'amazon:gb:london', percent: 10 },
      distributionLabel3: { loadZone: 'amazon:gb:london', percent: 10 },
      distributionLabel4: { loadZone: 'amazon:gb:london', percent: 10 },
      distributionLabel5: { loadZone: 'amazon:gb:london', percent: 10 },
      distributionLabel7: { loadZone: 'amazon:gb:london', percent: 10 },
      distributionLabel8: { loadZone: 'amazon:gb:london', percent: 10 },
      distributionLabel9: { loadZone: 'amazon:gb:london', percent: 10 },
      distributionLabel0: { loadZone: 'amazon:gb:london', percent: 10 },
      distributionLabel10: { loadZone: 'amazon:gb:london', percent: 10 }
    },
    projectID: 3755372,
    name: __ENV.CLOUDTESTNAME_PROCESS,
    notes: `Test run for ${__ENV.ENV} environment`,
    discardResponseBodies: true
  }
}

// Main test function
export default async function () {
  const currentScenario = scenario.name
  const mpid = extractMpidFromScenarioName(currentScenario)

  if (!mpid) {
    console.error(
      `Unable to determine MPID from scenario name: ${currentScenario}`
    )
    return
  }

  const matchingObject = config.mpidDetails.find(item => item.name === mpid)

  if (!matchingObject) {
    console.error(`No matching config found for MPID: ${mpid}`)
    return
  }

  const { includedIfTypes, updateMPAN, defaultMPAN, mpanPrefix } =
    matchingObject
  if (!includedIfTypes || includedIfTypes.length === 0) {
    console.error(`No interface types configured for MPID: ${mpid}`)
    return
  }

  const selectedInterfaceType = randomItem(includedIfTypes)

  const url = `${__ENV.BASEURL_SOAK}${
    __ENV.SUBPATH_SOAK_PROCESS
  }${mpid.toLowerCase()}/${selectedInterfaceType}`

  let events = []

  for (let i = 0; i < messagesPerRequest; i++) {
    const matchingMessage = data.find(
      msg => msg.payload.CommonBlock.S0.interfaceID === selectedInterfaceType
    )

    if (!matchingMessage) {
      console.error(
        `No matching message found for interfaceID: ${selectedInterfaceType}`
      )
      return
    }

    let message = JSON.parse(JSON.stringify(matchingMessage))
    const randomUUID = uuidv4()

    if (updateMPAN) {
      const mpan = (await generateMPANCore(mpanPrefix)).toString()
      // console.log(`Generated MPAN: ${mpan} for MPID: ${mpid}`)
      try {
        message.payload.CommonBlock.M0.MPANCore = `${mpan}`
      } catch {}
      try {
        message.payload.CommonBlock.M1.principalMPAN = `${mpan}`
      } catch {}
    }

    const date = new Date()

    // Get the ISO string and replace the 'Z' with '+00:00'
    let formattedDate = date.toISOString().split('.')[0]
    formattedDate = formattedDate + '+00:00'

    console.log(`Generated Timestamp: ${formattedDate} for MPID: ${mpid}`)

    message.payload.CommonBlock.S1.senderUniqueReference = `S-${randomUUID}`
    message.payload.CommonBlock.S1.senderTimestamp = formattedDate
    message.payload.CommonBlock.D0.transactionID = `T-${randomUUID}`
    message.payload.CommonBlock.D0.transactionTimestamp = formattedDate

    if (__ENV.REPLAY_IND === 'true') {
      message.payload.CommonBlock.D0.replayIndicator = true
    }

    events.push(message)
  }

  const requestBody = JSON.stringify(events)
  const params = {
    headers: await getHeaders(requestBody, url, privateKey, base64EncodedCert),
    timeout: '300s'
  }

  const res = http.post(url, requestBody, params)
  requestCount.add(1)

  if (currentScenario.toLowerCase().includes('tst1r')) {
    tst1rRequestcount.add(1)
    if (selectedInterfaceType.toLowerCase() === 'if-004') {
      tst1ridno4Requestcount.add(1)
    }
    if (selectedInterfaceType.toLowerCase() === 'if-005') {
      tst1ridno5Requestcount.add(1)
    }
    if (selectedInterfaceType.toLowerCase() === 'if-044') {
      tst1rlocus44Requestcount.add(1)
    }
    if (selectedInterfaceType.toLowerCase() === 'if-045') {
      tst1rlocus45Requestcount.add(1)
    }
  }
  if (currentScenario.toLowerCase().includes('tst2r')) {
    tst2rRequestcount.add(1)
  }
  if (currentScenario.toLowerCase().includes('tst3p')) {
    tst3pRequestcount.add(1)
  }
  if (currentScenario.toLowerCase().includes('tst4p')) {
    tst4pRequestcount.add(1)
  }
  if (currentScenario.toLowerCase().includes('tst5p')) {
    tst5pRequestcount.add(1)
  }
  if (currentScenario.toLowerCase().includes('tst6p')) {
    tst6pRequestcount.add(1)
  }

  if (__ENV.DEBUGGING === 'true') {
    console.log(
      JSON.stringify({
        URL: url,
        StatusCode: res.status,
        Timestamp: new Date().toISOString(),
        Mpid: mpid,
        RequestHeaders: params.headers,
        RequestBody: requestBody,
        ResponseBody: res.body
      })
    )
  }

  const successStatusCode = check(res, {
    'status is 201': r => r.status === 201
  })

  if (!successStatusCode) {
    const status = res.status

    if (status === 502) {
      console.error(`502 Bad Gateway - ${url} at ${new Date().toISOString()}`)
      error502Count.add(1)
    } else if (status === 503) {
      console.error(
        `503 Service Unavailable - ${url} at ${new Date().toISOString()}`
      )
      error503Count.add(1)
    } else if (status === 504) {
      console.error(
        `504 Gateway Timeout - ${url} at ${new Date().toISOString()}`
      )
      error504Count.add(1)
    } else {
      console.error(
        `Invalid Status Code: ${status} from Scenario: ${currentScenario}. Response Time: ${res.timings.duration}ms at ${res.headers['Date']}`
      )
      statusCodeCounterErrors.add(1)
    }

    sleep(0.2)
  }
}

// This function runs once after the test completes
export function teardown (data) {
  let endTime = new Date().toISOString()

  console.info('\n========== TEST SUMMARY ==========')
  console.info(`Start Time : ${data.startTime}`)
  console.info(`End Time   : ${endTime}`)
  console.info('==================================')
}
