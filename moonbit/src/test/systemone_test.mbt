///|
let systemone_endpoint = "https://api.typesafe.ai/v1/systemone"

///|
let systemone_success = b"{\"model\":\"jev-1.14.0\",\"answers\":{\"accurate\":{\"type\":\"noul\",\"noul\":0.625}}}"

///|
let workers_success = b"{\"success\":true,\"result\":{\"state\":\"Completed\",\"result\":{\"model\":\"jev-1.14.0\",\"answers\":{\"accurate\":{\"type\":\"noul\",\"noul\":0.625}}}}}"

///|
fn systemone_request(
  endpoint~ : String = systemone_endpoint,
  model? : String,
  cache_dir~ : @path.Path = @path.Path("tmp"),
  ttl~ : Int32 = 60,
) -> @decision_kit.PredicateRequest raise {
  let connection = @decision_kit.Connection::jev(
    cache_dir~,
    ttl~,
    endpoint~,
    scope="local-demo",
    model?,
  )
  @decision_kit.PredicateRequest::new(
    connection~,
    predicate=title_predicate,
    input="🌙\n東京:test",
  )
}

///|
async test "direct System One uses the independently calculated shared Unicode cache identity" {
  let file = @fs.read_file("fixtures/jev-systemone-v1.json")
  guard @json.parse(file.text()) is Object(vector) else {
    fail("Invalid shared System One fixture")
  }
  let connection = @decision_kit.Connection::jev(
    cache_dir=@path.Path("tmp"),
    endpoint=field(vector, "endpoint"),
    scope=field(vector, "scope"),
    model=field(vector, "model"),
  )
  let request = @decision_kit.PredicateRequest::new(
    connection~,
    predicate=fixture_predicate(vector),
    input=field(vector, "input"),
  )
  @assertions.assert_eq(request.key(), field(vector, "key"))
  @assertions.assert_eq(request.key(), systemone_request().key())
}

///|
async test "System One sends a top-level state and Noul to both official and pinned endpoints" {
  let cache_dir = @path.Path(@fs.tmpdir(prefix="decision-kit"))
  defer @fs.rmdir(cache_dir.to_string(), recursive=true)
  for url in [systemone_endpoint, pinned_proxy] {
    let pin = if url == systemone_endpoint { None } else { Some(url) }
    let model = if pin is None { "jev-latest" } else { "deployed-jev" }
    let remote = @decision_kit.Remote::new(
      token="typesafe-token",
      endpoint?=pin,
      transport=fn(actual, headers, body) raise {
        @assertions.assert_eq(actual, url)
        @assertions.assert_eq(headers, {
          "authorization": "Bearer typesafe-token",
          "content-type": "application/json",
        })
        let expected : Json = {
          "model": Json::string(model),
          "state": "🌙\n東京:test",
          "questions": {
            "accurate": {
              "type": "noul",
              "instructions": "Does the test title describe its assertion?",
            },
          },
        }
        assert_true(body == expected)
        (200, systemone_success)
      },
    )
    let request = systemone_request(cache_dir~, endpoint=url, model~)
    inspect(@decision_kit.read(request~, now=1000, remote~), content="0.625")
  }
}

///|
async test "Workers AI keeps its envelope and Gateway header on a pinned proxy" {
  let cache_dir = @path.Path(@fs.tmpdir(prefix="decision-kit"))
  defer @fs.rmdir(cache_dir.to_string(), recursive=true)
  let request = jev_request(
    cache_dir~,
    endpoint=pinned_proxy,
    model="typesafe/custom-jev",
  )
  let remote = @decision_kit.Remote::new(
    token="workers-token",
    endpoint=pinned_proxy,
    transport=fn(url, headers, body) raise {
      @assertions.assert_eq(url, pinned_proxy)
      @assertions.assert_eq(headers, {
        "authorization": "Bearer workers-token",
        "cf-aig-gateway-id": "team",
        "content-type": "application/json",
      })
      let expected : Json = {
        "model": "typesafe/custom-jev",
        "input": {
          "state": "🌙\n東京:test",
          "questions": {
            "accurate": {
              "type": "noul",
              "instructions": "Does the test title describe its assertion?",
            },
          },
        },
      }
      assert_true(body == expected)
      (
        200, b"{\"success\":true,\"result\":{\"state\":\"Completed\",\"result\":{\"answers\":{\"accurate\":{\"type\":\"noul\",\"noul\":0.625}}}}}",
      )
    },
  )
  inspect(@decision_kit.read(request~, now=1000, remote~), content="0.625")
}

///|
async test "pinned provider-native Gateway uses one or two credentials independently of cache mode" {
  let cache_dir = @path.Path(@fs.tmpdir(prefix="decision-kit"))
  defer @fs.rmdir(cache_dir.to_string(), recursive=true)
  let url = "https://gateway.ai.cloudflare.com/v1/example/team/typesafe/systemone"
  let request = systemone_request(cache_dir~, endpoint=url)
  let modes : Array[(String?, @decision_kit.RemoteCache?)] = [
    (None, None),
    (Some("gateway-token"), Some(@decision_kit.RemoteCache::None)),
    (Some("gateway-token"), Some(@decision_kit.RemoteCache::Cloudflare)),
  ]
  for i, mode in modes {
    let (gateway_token, remote_cache) = mode
    let remote = @decision_kit.Remote::new(
      token="primary-token",
      endpoint=url,
      gateway_token?,
      remote_cache?,
      transport=fn(actual, headers, body) raise {
        @assertions.assert_eq(actual, url)
        assert_true(body == request.body())
        let expected = { "content-type": "application/json" }
        if gateway_token is Some(token) {
          expected["authorization"] = "Bearer primary-token"
          expected["cf-aig-authorization"] = "Bearer \{token}"
        } else {
          expected["cf-aig-authorization"] = "Bearer primary-token"
        }
        if remote_cache is Some(@decision_kit.RemoteCache::Cloudflare) {
          expected["cf-aig-cache-key"] = "decision-v1-\{request.key()}"
          expected["cf-aig-cache-ttl"] = "60"
          expected["cf-aig-skip-cache"] = "false"
        }
        @assertions.assert_eq(headers, expected)
        (200, systemone_success)
      },
    )
    let now = 1000L + 60L * i.to_int64()
    inspect(@decision_kit.read(request~, now~, remote~), content="0.625")
  }
  @assertions.assert_eq(
    @fs.readdir(cache_dir.to_string(), include_hidden=true),
    ["\{request.key()}.json"],
  )
}

///|
async test "responses cannot cross wire protocols or report a provider error" {
  let cache_dir = @path.Path(@fs.tmpdir(prefix="decision-kit"))
  defer @fs.rmdir(cache_dir.to_string(), recursive=true)
  let invalid = [
    (systemone_request(cache_dir~), workers_success),
    (systemone_request(cache_dir~), success),
    (
      systemone_request(cache_dir~),
      b"{\"error\":\"failed\",\"model\":\"jev-latest\",\"answers\":{\"accurate\":{\"type\":\"noul\",\"noul\":0.625}}}",
    ),
    (jev_request(cache_dir~), systemone_success),
    (request(cache_dir~), systemone_success),
  ]
  for pair in invalid {
    let (request, body) = pair
    let remote = @decision_kit.Remote::new(token="test-token", transport=(
      _,
      _,
      _,
    ) => (200, body))
    guard capture(async fn() { @decision_kit.read(request~, now=1000, remote~) })
      is Err(@decision_kit.InvalidResponse) else {
      fail("Expected the selected protocol to reject the response")
    }
  }
  @assertions.assert_eq(
    @fs.readdir(cache_dir.to_string(), include_hidden=true),
    [],
  )
}
