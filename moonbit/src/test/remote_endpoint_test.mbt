///|
let pinned_proxy = "https://decision.proxy.test:8443/custom%20predicates/v2/"

///|
test "a remote pin must be an absolute HTTPS URL without embedded credentials" {
  for
    url in [
      "/decide", "http://proxy.test/decide", "https://user@proxy.test/decide", "https://proxy.test:65536/decide",
    ] {
    let result = Ok(@decision_kit.Remote::new(token="token", endpoint=url)) catch {
      err => Err(err)
    }
    guard result is Err(@decision_kit.InvalidEndpoint) else {
      fail("Expected a rejected remote pin: \{url}")
    }
  }
}

///|
async test "a separate Gateway token is rejected on every other authority" {
  let cache_dir = @path.Path(@fs.tmpdir(prefix="decision-kit"))
  defer @fs.rmdir(cache_dir.to_string(), recursive=true)
  for
    url in [
      "https://api.cloudflare.com/client/v4/accounts/example/ai/run", "https://gateway.ai.cloudflare.com.evil.test/v1/example/team/jev",
      "https://gateway.ai.cloudflare.com:8443/v1/example/team/jev", "https://api.typesafe.ai/v1/systemone",
    ] {
    let result = Ok(
      @decision_kit.Remote::new(
        token="provider-token",
        endpoint=url,
        gateway_token="gateway-token",
      ),
    ) catch {
      err => Err(err)
    }
    guard result is Err(@decision_kit.InvalidEndpoint) else {
      fail("Gateway tokens require the exact Gateway authority")
    }
  }
  let transport : @decision_kit.Transport = fn(_, _, _) raise {
    fail("Never send the Gateway token to a direct provider")
  }
  let remote = @decision_kit.Remote::new(
    token="provider-token",
    gateway_token="gateway-token",
    transport~,
  )
  guard capture(async fn() {
      @decision_kit.read(
        request=systemone_request(cache_dir~),
        now=1000,
        remote~,
      )
    })
    is Err(@decision_kit.InvalidEndpoint) else {
    fail("Expected endpoint rejection for the unpinned token")
  }
}

///|
test "a separate Gateway token must be a single bearer value" {
  let result = Ok(
    @decision_kit.Remote::new(
      token="provider-token",
      endpoint="https://gateway.ai.cloudflare.com/v1/example/team/type-safe",
      gateway_token="token\r\nInjected: header",
    ),
  ) catch {
    err => Err(err)
  }
  guard result is Err(@decision_kit.InvalidToken) else {
    fail("Expected invalid Gateway token rejection")
  }
}

///|
async test "unknown endpoints require a pin and a pin overrides standard endpoint trust" {
  let cache_dir = @path.Path(@fs.tmpdir(prefix="decision-kit"))
  defer @fs.rmdir(cache_dir.to_string(), recursive=true)
  let calls = @ref.Ref(0)
  let transport : @decision_kit.Transport = fn(_, _, _) {
    calls.val += 1
    (200, success)
  }
  let pins = [
    (pinned_proxy, @decision_kit.Remote::new(token="token", transport~)),
    (
      "https://decision.proxy.test:8443/custom%20predicates/v2",
      @decision_kit.Remote::new(
        token="token",
        endpoint=pinned_proxy,
        transport~,
      ),
    ),
    (
      "https://api.openai.com/v1/decisions",
      @decision_kit.Remote::new(
        token="token",
        endpoint=pinned_proxy,
        transport~,
      ),
    ),
    (
      endpoint,
      @decision_kit.Remote::new(
        token="token",
        endpoint=pinned_proxy,
        transport~,
      ),
    ),
    (
      "https://api.typesafe.ai/v1/systemone",
      @decision_kit.Remote::new(token="token", transport~),
    ),
    (
      "https://gateway.ai.cloudflare.com.evil.test/v1/account/team/openai/decisions",
      @decision_kit.Remote::new(token="token", transport~),
    ),
    (
      "https://gateway.ai.cloudflare.com:8443/v1/account/team/openai/decisions",
      @decision_kit.Remote::new(token="token", transport~),
    ),
  ]
  let unpinned = @decision_kit.Remote::new(token="token", transport~)
  for
    url in [
      "https://gateway.ai.cloudflare.com/v1//team/openai/decisions", "https://gateway.ai.cloudflare.com/v1/account//openai/decisions",
      "https://gateway.ai.cloudflare.com/v1/account/extra/team/openai/decisions",
      "https://gateway.ai.cloudflare.com/v1/account/team/openai/decisions/extra",
      "https://gateway.ai.cloudflare.com/v1/account/team/openai/decisions/", "https://api.openai.com/v1/decisions/",
    ] {
    pins.push((url, unpinned))
  }
  for pair in pins {
    let (url, remote) = pair
    guard capture(async fn() {
        @decision_kit.read(
          request=request(cache_dir~, endpoint=url),
          now=1000,
          remote~,
        )
      })
      is Err(@decision_kit.InvalidEndpoint) else {
      fail("Expected endpoint rejection before transport: \{url}")
    }
  }
  @assertions.assert_eq(calls.val, 0)
}

///|
async test "OpenAI pin preserves the full proxy path and caching controls only remote cache headers" {
  let cache_dir = @path.Path(@fs.tmpdir(prefix="decision-kit"))
  defer @fs.rmdir(cache_dir.to_string(), recursive=true)
  let pin = "https://Decision.proxy.test:8443/placeholder/../custom%20predicates/v2/?region=test#local"
  let request = request(cache_dir~, endpoint=pin)
  let key = request.key()
  let calls = @ref.Ref(0)
  let policies : Array[@decision_kit.RemoteCache?] = [
    None,
    Some(@decision_kit.RemoteCache::Cloudflare),
    Some(@decision_kit.RemoteCache::None),
  ]
  for index, policy in policies {
    let remote = @decision_kit.Remote::new(
      token="test-token",
      endpoint=pin,
      remote_cache?=policy,
      transport=fn(url, headers, body) raise {
        calls.val += 1
        @assertions.assert_eq(url, "\{pinned_proxy}?region=test")
        let expected = {
          "authorization": "Bearer test-token",
          "content-type": "application/json",
        }
        if policy is Some(@decision_kit.RemoteCache::Cloudflare) {
          expected["cf-aig-cache-key"] = "decision-v1-\{key}"
          expected["cf-aig-cache-ttl"] = "60"
          expected["cf-aig-skip-cache"] = "false"
        }
        @assertions.assert_eq(headers, expected)
        assert_true(body == request.body())
        (200, success)
      },
    )
    let now = 1000L + index.to_int64() * 60L
    inspect(@decision_kit.read(request~, now~, remote~), content="0.75")
    inspect(@decision_kit.read(request~, now~), content="0.75")
    @assertions.assert_eq(
      @fs.readdir(cache_dir.to_string(), include_hidden=true),
      ["\{key}.json"],
    )
  }
  @assertions.assert_eq(calls.val, 3)
}

///|
async test "standard OpenAI routes keep their authentication when cache headers are omitted" {
  let cache_dir = @path.Path(@fs.tmpdir(prefix="decision-kit"))
  defer @fs.rmdir(cache_dir.to_string(), recursive=true)
  for url in [endpoint, "https://api.openai.com/v1/decisions"] {
    let direct = url != endpoint
    let policy = if direct {
      None
    } else {
      Some(@decision_kit.RemoteCache::None)
    }
    let remote = @decision_kit.Remote::new(
      token="test-token",
      remote_cache?=policy,
      transport=fn(actual, headers, _) raise {
        @assertions.assert_eq(actual, url)
        let key = if direct { "authorization" } else { "cf-aig-authorization" }
        let expected = { "content-type": "application/json" }
        expected[key] = "Bearer test-token"
        @assertions.assert_eq(headers, expected)
        (200, success)
      },
    )
    inspect(
      @decision_kit.read(
        request=request(cache_dir~, endpoint=url),
        now=1000,
        remote~,
      ),
      content="0.75",
    )
  }
}
