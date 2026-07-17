import http from 'k6/http'
import { check, sleep } from 'k6'
import { Counter } from 'k6/metrics'
import { uuidv4 } from 'https://jslib.k6.io/k6-utils/1.4.0/index.js'
import { SharedArray } from 'k6/data'
import { scenario } from 'k6/execution'
import { randomItem } from 'https://jslib.k6.io/k6-utils/1.2.0/index.js'

// This function runs once before the test starts
export function setup () {
  return { startTime: new Date().toISOString() } // Capture start time
}

export let error429Count = new Counter('status_codes_429')
export let error502Count = new Counter('errors_502')
export let error503Count = new Counter('errors_503')
export let error504Count = new Counter('errors_504')
export let statusCodeCounterErrors = new Counter('status_codes_errors')
export let messageCounterTst1rIdno = new Counter('message_count_tst1r_idno')
export let messageCounterTst1rLocus = new Counter('message_count_tst1r_locus')
export let messageCounterTst2r = new Counter('message_count_tst2r')
export let messageCounterTst3p = new Counter('message_count_tst3p')
export let messageCounterTst4p = new Counter('message_count_tst4p')
export let messageCounterTst5p = new Counter('message_count_tst5p')
export let messageCounterTst6p = new Counter('message_count_tst6p')
export let messageCounterTst1rIdno_replay = new Counter(
  'message_count_tst1r_idno_replay'
)
export let messageCounterTst1rLocus_replay = new Counter(
  'message_count_tst1r_locus_replay'
)
export let messageCounterTst2r_replay = new Counter(
  'message_count_tst2r_replay'
)
export let messageCounterTst3p_replay = new Counter(
  'message_count_tst3p_replay'
)
export let messageCounterTst4p_replay = new Counter(
  'message_count_tst4p_replay'
)
export let messageCounterTst5p_replay = new Counter(
  'message_count_tst5p_replay'
)
export let messageCounterTst6p_replay = new Counter(
  'message_count_tst6p_replay'
)

// Load configuration from config.json
const config = new SharedArray('config', function () {
  return [JSON.parse(open(`/config/config.json`, 'r'))]
})[0] // we return an array with one element, so access it via [0]

if (!config) {
  throw new Error(`Failed to open file: config file`)
}

const cert = open(`/certs/cert.pem`) // Read certificate file
const key = open(`/certs/key.pem`) // Read private key file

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
const testGroupName = (__ENV.CLOUDTESTNAME_PULL || '').toLowerCase()

let activeScenarios = {}
let thresholds = {}

for (const scenarioGroup of config.optionsPerScenario) {
  const groupName = scenarioGroup.name.toLowerCase()

  if (groupName === testGroupName) {
    // How many MPIDs in this group
    const mpids = scenarioGroup.mpids

    // Params for this group
    const { duration, minVus, maxVus, targetRequests } = scenarioGroup.params

    // For each MPID, create a scenario entry
    for (const mpid of mpids) {
      // console.log(mpid, duration, minVus, maxVus, targetRequests)
      // Optionally, you can verify mpid is included in config.mpidDetails
      const mpidDetails = config.mpidDetails.find(m => m.name === mpid)
      if (!mpidDetails || !mpidDetails.include) continue

      const scenarioName = `${groupName}_${mpid.toLowerCase()}`

      activeScenarios[scenarioName] = {
        executor: 'shared-iterations',
        iterations: targetRequests,
        maxDuration: duration,
        vus: minVus,
        gracefulStop: '30s'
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
  // thresholds,
  tlsAuth: [
    {
      cert: cert,
      key: key
    }
  ],
  cloud: {
    distribution: {
      distributionLabel1: { loadZone: 'amazon:gb:london', percent: 100 }
    },
    projectID: 3755372,
    name: __ENV.CLOUDTESTNAME_PULL,
    notes: `Test run for ${__ENV.ENV} environment`,
    discardResponseBodies: true
  }
}

// Main test function
export default function () {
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

  const { apiKeys, routeGroups, noOfEvents } = matchingObject
  if (!apiKeys || apiKeys.length === 0) {
    console.error(`No api keys configured for MPID: ${mpidRole}`)
    return
  }

  if (!routeGroups) {
    // Default to empty array if none configured
    routeGroups = []
  }

  let url
  let pullRequestId = uuidv4()
  let url_replay

  if (routeGroups.length > 0) {
    const routeGroupIndex = scenario.iterationInTest % routeGroups.length
    const routeGroup = routeGroups[routeGroupIndex]

    url = `${__ENV.BASEURL_SOAK}${__ENV.SUBPATH_SOAK_PULL}?pullRequestId=${pullRequestId}&noOfEvents=${noOfEvents}&routeGroup=${routeGroup}`

    let apiKey = randomItem(apiKeys)
    if (!apiKey) {
      console.error(`No API key found for MPID: ${mpid}`)
      return
    }

    let params = {
      headers: {
        'x-api-key': apiKey,
        'Content-Type': 'application/json'
      },
      timeout: '300s', // <-- Set timeout here
      tags: {
        mpid: mpid // <-- ✅ Add this tag
      }
    }

    const res = http.get(url, params)
    handleResponse(res, mpid, apiKey, currentScenario)

    if (res.status !== 200 && res.status !== 204) {
      console.error(
        `Failed to fetch data for MPID: ${mpid} with status: ${res.status}. Going to sleep for 3 seconds then replay the request.`
      )
      url_replay = `${__ENV.BASEURL_SOAK}${__ENV.SUBPATH_SOAK_PULL_REPLAY}?pullRequestId=${pullRequestId}`
      let totalElapsed = 0
      let delay = 10 // Start at 10 seconds

      while (totalElapsed < 300) {
        sleep(delay)
        totalElapsed += delay

        const retryRes = http.get(url_replay, params)

        // Check if successful, and exit loop if so
        if (retryRes.status === 200 || retryRes.status === 204) {
          handleResponseReplay(retryRes, mpid, apiKey, currentScenario)
          break
        }

        // If not successful, still handle and log
        handleResponseReplay(retryRes, mpid, apiKey, currentScenario)

        // Increase delay for next retry
        delay = Math.min(delay + 10, 60)
      }
    }
  } else {
    // Fallback when no routeGroups (e.g. for tst3p, tst4p, etc.)
    url = `${__ENV.BASEURL_SOAK}${__ENV.SUBPATH_SOAK_PULL}?pullRequestId=${pullRequestId}&noOfEvents=${noOfEvents}`

    let apiKey = randomItem(apiKeys)
    if (!apiKey) {
      console.error(`No API key found for MPID: ${mpid}`)
      return
    }

    let params = {
      headers: {
        'x-api-key': apiKey,
        'Content-Type': 'application/json'
      },
      timeout: '300s', // <-- Set timeout here
      tags: {
        mpid: mpid // <-- ✅ Add this tag
      }
    }

    const res = http.get(url, params)

    handleResponse(res, mpid, apiKey, currentScenario)

    if (res.status !== 200 && res.status !== 204) {
      console.error(
        `Failed to fetch data for MPID: ${mpid} with status: ${res.status}. Going to sleep for several seconds then replay the request.`
      )
      url_replay = `${__ENV.BASEURL_SOAK}${__ENV.SUBPATH_SOAK_PULL_REPLAY}?pullRequestId=${pullRequestId}`
      let totalElapsed = 0
      let delay = 10 // Start at 10 seconds

      while (totalElapsed < 300) {
        sleep(delay)
        totalElapsed += delay

        console.log(
          `Retrying request to ${url_replay} after ${delay} seconds. Current elapsed time set to ${totalElapsed} seconds...`
        )

        const retryRes = http.get(url_replay, params)

        // Check if successful, and exit loop if so
        if (retryRes.status === 200 || retryRes.status === 204) {
          handleResponseReplay(retryRes, mpid, apiKey, currentScenario)
          break
        }

        // If not successful, still handle and log
        handleResponseReplay(retryRes, mpid, apiKey, currentScenario)

        // Increase delay for next retry
        delay = Math.min(delay + 10, 60)
      }
    }
  }

  // sleep(5) // Final sleep after completing iteration
}

function handleResponse (res, mpid, apiKey, scenarioName) {
  if (res.status === 200) {
    const responseBody = res.json()
    const dipEvents = responseBody.dipEvents
    const noOfEvents = dipEvents.length
    const remainingEvents = responseBody.remainingEvents

    if (__ENV.DEBUGGING === 'true') {
      console.log(`\nURL: ${res.url}`)
      console.log(`Status: ${res.status}`)
      console.log(`Response Time: ${res.timings.duration} ms`)
      console.log(`MPID: ${mpid}`)
      console.log(`NoOfEvents: ${noOfEvents}`)
      console.log(`RemainingEvents: ${remainingEvents}`)
    }

    if (mpid.toLowerCase() === 'tst1r_idno') {
      messageCounterTst1rIdno.add(noOfEvents)
    } else if (mpid.toLowerCase() === 'tst1r_locus') {
      messageCounterTst1rLocus.add(noOfEvents)
    } else if (mpid.toLowerCase() === 'tst2r') {
      messageCounterTst2r.add(noOfEvents)
    } else if (mpid.toLowerCase() === 'tst3p') {
      messageCounterTst3p.add(noOfEvents)
    } else if (mpid.toLowerCase() === 'tst4p') {
      messageCounterTst4p.add(noOfEvents)
    } else if (mpid.toLowerCase() === 'tst5p') {
      messageCounterTst5p.add(noOfEvents)
    } else if (mpid.toLowerCase() === 'tst6p') {
      messageCounterTst6p.add(noOfEvents)
    }
  }

  const success = check(res, {
    'status is 200|204': r => r.status === 200 || r.status === 204
  })

  if (!success) {
    const status = res.status

    if (status === 502) {
      console.error(
        `502 Bad Gateway - ${res.url} at ${new Date().toISOString()}`
      )
      error502Count.add(1)
    } else if (status === 503) {
      console.error(
        `503 Service Unavailable - ${res.url} at ${new Date().toISOString()}`
      )
      error503Count.add(1)
    } else if (status === 504) {
      console.error(
        `504 Gateway Timeout - ${res.url} at ${new Date().toISOString()}`
      )
      error504Count.add(1)
    } else if (status === 429) {
      console.error(`429 - ${res.url} at ${new Date().toISOString()}`)
      error429Count.add(1)
    } else {
      console.error(
        `Invalid Status Code: ${status} from Scenario: ${scenarioName}. Response Time: ${res.timings.duration}ms at ${res.headers['Date']}`
      )
      statusCodeCounterErrors.add(1)
    }

    sleep(10)
  }

  if (__ENV.DEBUGGING === 'true') {
    console.log(
      JSON.stringify({
        URL: res.url,
        StatusCode: res.status,
        Timestamp: new Date().toISOString(),
        Response: res,
        Request: res.request.headers
      })
    )
  }
}

function handleResponseReplay (res, mpid, apiKey, scenarioName) {
  if (res.status === 200) {
    let responseBody

    try {
      // Attempt to parse the response body as JSON
      responseBody = res.json()
    } catch (e) {
      console.error(`Failed to parse JSON response: ${e.message}`)
      return
    }
    const noOfEvents = responseBody.length

    if (__ENV.DEBUGGING === 'true') {
      console.log(`\nURL: ${res.url}`)
      console.log(`Status: ${res.status}`)
      console.log(`Response Time: ${res.timings.duration} ms`)
      console.log(`MPID: ${mpid}`)
      console.log(`NoOfEvents: ${noOfEvents}`)
    }

    if (mpid.toLowerCase() === 'tst1r_idno') {
      messageCounterTst1rIdno.add(noOfEvents)
    } else if (mpid.toLowerCase() === 'tst1r_locus') {
      messageCounterTst1rLocus.add(noOfEvents)
    } else if (mpid.toLowerCase() === 'tst2r') {
      messageCounterTst2r.add(noOfEvents)
    } else if (mpid.toLowerCase() === 'tst3p') {
      messageCounterTst3p.add(noOfEvents)
    } else if (mpid.toLowerCase() === 'tst4p') {
      messageCounterTst4p.add(noOfEvents)
    } else if (mpid.toLowerCase() === 'tst5p') {
      messageCounterTst5p.add(noOfEvents)
    } else if (mpid.toLowerCase() === 'tst6p') {
      messageCounterTst6p.add(noOfEvents)
    }
  }

  const success = check(res, {
    'status is 200|204': r => r.status === 200 || r.status === 204
  })

  if (!success) {
    const status = res.status

    if (status === 502) {
      console.error(
        `502 Bad Gateway - ${res.url} at ${new Date().toISOString()}`
      )
      error502Count.add(1)
    } else if (status === 503) {
      console.error(
        `503 Service Unavailable - ${res.url} at ${new Date().toISOString()}`
      )
      error503Count.add(1)
    } else if (status === 504) {
      console.error(
        `504 Gateway Timeout - ${res.url} at ${new Date().toISOString()}`
      )
      error504Count.add(1)
    } else if (status === 429) {
      console.error(`429 - ${res.url} at ${new Date().toISOString()}`)
      error429Count.add(1)
    } else {
      console.error(
        `Invalid Status Code: ${status} from Scenario: ${scenarioName}. Response Time: ${res.timings.duration}ms at ${res.headers['Date']}`
      )
      statusCodeCounterErrors.add(1)
    }

    sleep(5) // Sleep for 10 seconds before retrying
  }

  if (__ENV.DEBUGGING === 'true') {
    console.log(
      JSON.stringify({
        URL: res.url,
        StatusCode: res.status,
        Timestamp: new Date().toISOString(),
        Response: res,
        Request: res.request.headers
      })
    )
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
