///|
let jev_endpoint = "https://api.cloudflare.com/client/v4/accounts/example/ai/run"

///|
fn jev_request(
  endpoint~ : String = jev_endpoint,
  gateway_id~ : String = "team",
  model? : String,
  cache_dir~ : @path.Path = @path.Path("tmp"),
  ttl~ : Int32 = 60,
) -> @decision_kit.PredicateRequest raise {
  let connection = @decision_kit.Connection::jev(
    cache_dir~,
    ttl~,
    endpoint~,
    scope="local-demo",
    gateway_id~,
    model?,
  )
  @decision_kit.PredicateRequest::new(
    connection~,
    predicate=title_predicate,
    input="🌙\n東京:test",
  )
}

///|
async test "shared Jev v1 fixture includes Unicode text and the Gateway ID in the digest" {
  let file = @fs.read_file("fixtures/jev-predicate-v1.json")
  guard @json.parse(file.text()) is Object(vector) else {
    fail("Invalid shared fixture")
  }
  let connection = @decision_kit.Connection::jev(
    cache_dir=@path.Path("tmp"),
    endpoint=field(vector, "endpoint"),
    gateway_id=field(vector, "gatewayId"),
    scope=field(vector, "scope"),
  )
  let request = @decision_kit.PredicateRequest::new(
    connection~,
    predicate=fixture_predicate(vector),
    input=field(vector, "input"),
  )
  @assertions.assert_eq(request.key(), field(vector, "key"))
}

///|
async test "Jev sends one authenticated Noul question and reuses only the matching Gateway cache entry" {
  let cache_dir = @path.Path(@fs.tmpdir(prefix="decision-kit"))
  defer @fs.rmdir(cache_dir.to_string(), recursive=true)
  let gateway_id = "custom/team.name"
  let request = jev_request(cache_dir~, gateway_id~)
  let calls = @ref.Ref(0)
  let remote = @decision_kit.Remote::new(token="test-token", transport=fn(
    url,
    headers,
    body,
  ) raise {
    calls.val += 1
    @assertions.assert_eq(url, jev_endpoint)
    @assertions.assert_eq(headers, {
      "authorization": "Bearer test-token",
      "cf-aig-gateway-id": gateway_id,
      "cf-aig-cache-key": "decision-v1-\{request.key()}",
      "cf-aig-cache-ttl": "60",
      "cf-aig-skip-cache": "false",
      "content-type": "application/json",
    })
    let expected : Json = {
      "model": "typesafe/jev",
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
      200, b"{\"success\":true,\"result\":{\"state\":\"Completed\",\"result\":{\"model\":\"jev-1.13.0\",\"answers\":{\"accurate\":{\"type\":\"noul\",\"noul\":0}},\"usage\":{\"input_tokens\":42,\"output_tokens\":1}}}}",
    )
  })
  guard capture(async fn() { @decision_kit.read(request~, now=1000) })
    is Err(@decision_kit.CacheMiss) else {
    fail("Expected an offline miss before explicitly opting in")
  }
  inspect(@decision_kit.read(request~, now=1000, remote~), content="0")
  inspect(@decision_kit.read(request~, now=1059, remote~), content="0")
  @assertions.assert_eq(calls.val, 1)
  let other_gateway = jev_request(cache_dir~, gateway_id="other")
  guard capture(async fn() {
      @decision_kit.read(request=other_gateway, now=1059)
    })
    is Err(@decision_kit.CacheMiss) else {
    fail("A different Gateway cannot read the cached judgment")
  }
}

///|
async test "Jev does not send a Gateway ID that breaks HTTP header framing" {
  let cache_dir = @path.Path(@fs.tmpdir(prefix="decision-kit"))
  defer @fs.rmdir(cache_dir.to_string(), recursive=true)
  let request = jev_request(cache_dir~, gateway_id="team\r\nInjected: header")
  let remote = @decision_kit.Remote::new(token="test-token", transport=fn(
    _,
    _,
    _,
  ) raise {
    fail("Never pass a header with line breaks to the transport")
  })
  guard capture(async fn() { @decision_kit.read(request~, now=1000, remote~) })
    is Err(@decision_kit.InvalidHeaderValue) else {
    fail("Expected an HTTP header framing error")
  }
}

///|
async test "Jev rejects credential destinations, incomplete jobs and invalid answer coverage without caching" {
  let cache_dir = @path.Path(@fs.tmpdir(prefix="decision-kit"))
  defer @fs.rmdir(cache_dir.to_string(), recursive=true)
  let unexpected = @decision_kit.Remote::new(token="test-token", transport=fn(
    _,
    _,
    _,
  ) raise {
    fail("Never send Jev credentials to another destination")
  })
  for
    url in [
      "https://api.typesafe.ai/v1/systemone",
      "https://gateway.ai.cloudflare.com/v1/example/team/openai/decisions",
      "https://api.cloudflare.com@other.test/client/v4/accounts/example/ai/run",
      "\{jev_endpoint}/other",
      "https://api.cloudflare.com/client/v4/accounts//ai/run",
      "https://api.cloudflare.com/client/v4/accounts/extra/account/ai/run",
    ] {
    guard capture(async fn() {
        @decision_kit.read(
          request=jev_request(cache_dir~, endpoint=url),
          now=1000,
          remote=unexpected,
        )
      })
      is Err(@decision_kit.InvalidEndpoint) else {
      fail("Expected a fixed Jev credential destination")
    }
  }
  let request = jev_request(cache_dir~)
  for
    body in [
      b"{\"success\":false,\"result\":{\"state\":\"Completed\",\"result\":{\"model\":\"jev-1.13.0\",\"answers\":{\"accurate\":{\"type\":\"noul\",\"noul\":0}}}}}",
      b"{\"success\":true,\"result\":{\"state\":\"Running\",\"result\":{\"model\":\"jev-1.13.0\",\"answers\":{\"accurate\":{\"type\":\"noul\",\"noul\":0}}}}}",
      b"{\"success\":true,\"result\":{\"state\":\"Completed\",\"result\":{\"model\":\"jev-1.13.0\",\"answers\":{\"wrong\":{\"type\":\"noul\",\"noul\":0}}}}}",
      b"{\"success\":true,\"result\":{\"state\":\"Completed\",\"result\":{\"model\":\"jev-1.13.0\",\"answers\":{\"accurate\":{\"type\":\"noul\",\"noul\":0},\"extra\":{}}}}}",
      b"{\"success\":true,\"result\":{\"state\":\"Completed\",\"result\":{\"model\":\"jev-1.13.0\",\"answers\":{\"accurate\":{\"type\":\"noul\",\"noul\":1.01}}}}}",
      b"{\"success\":true,\"result\":{\"state\":\"Completed\",\"result\":{\"model\":\"jev-1.13.0\",\"answers\":{\"accurate\":{\"type\":\"score\",\"noul\":0}}}}}",
    ] {
    let remote = @decision_kit.Remote::new(token="test-token", transport=(
      _,
      _,
      _,
    ) => (200, body))
    guard capture(async fn() { @decision_kit.read(request~, now=1000, remote~) })
      is Err(@decision_kit.InvalidResponse) else {
      fail("Expected malformed Jev response rejection")
    }
  }
  @assertions.assert_eq(
    @fs.readdir(cache_dir.to_string(), include_hidden=true),
    [],
  )
}
