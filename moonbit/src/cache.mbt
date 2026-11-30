///|
fn epoch_seconds() -> Int64 {
  (@env.now() / 1000UL).reinterpret_as_int64()
}

///|
fn is_integer(value : Double) -> Bool {
  value.is_finite() && value.trunc() == value
}

///|
fn cache_path(request : PredicateRequest, cache_dir : @path.Path) -> @path.Path {
  cache_dir / "\{request.key()}.json"
}

///|
fn cached_probability(
  record~ : Json,
  request~ : PredicateRequest,
  ttl~ : Int32,
  now~ : Int64,
) -> Double raise PredicateError {
  guard record is Object(fields) &&
    fields.get("version") is Some(Number(1.0, ..)) &&
    fields.get("key") is Some(String(key)) &&
    key == request.key() &&
    fields.get("createdAt") is Some(Number(created, ..)) &&
    fields.get("expiresAt") is Some(Number(expires, ..)) &&
    is_integer(created) &&
    is_integer(expires) &&
    fields.get("probability") is Some(Number(probability, ..)) &&
    valid_probability(probability) else {
    raise InvalidCache
  }
  let now = now.to_double()
  guard now >= created && now < expires && now - created < ttl.to_double() else {
    raise CacheMiss
  }
  probability
}

///|
fn parse_json(bytes : Bytes) -> Json raise {
  @json.parse(@utf8.decode(bytes, ignore_bom=true), reject_duplicate_keys=true)
}

///|
/// Return an unexpired cached probability without making a network request.
pub async fn read_cached(
  request~ : PredicateRequest,
  cache_dir~ : @path.Path,
  ttl~ : Int32,
  now~ : Int64 = epoch_seconds(),
) -> Double {
  let directory = cache_dir.to_string()
  guard directory != "" && !directory.contains_code_unit(0) else {
    raise PredicateError::CacheReadFailed
  }
  let path = cache_path(request, cache_dir).to_string()
  let bytes = try {
    guard @fs.kind(path, follow_symlink=false) is Regular else {
      raise PredicateError::InvalidCache
    }
    let body = @fs.read_file(path)
    body.binary()
  } catch {
    @os_error.OSError(_) as err if err.is_ENOENT() =>
      raise PredicateError::CacheMiss
    PredicateError::InvalidCache => raise PredicateError::InvalidCache
    _ => raise PredicateError::CacheReadFailed
  }
  let record = parse_json(bytes) catch {
    _ => raise PredicateError::InvalidCache
  }
  cached_probability(record~, request~, ttl~, now~)
}

///|
async fn write_cache(
  request~ : PredicateRequest,
  cache_dir~ : @path.Path,
  ttl~ : Int32,
  now~ : Int64,
  probability~ : Double,
) -> Unit {
  let created = now.to_double()
  let expires = created + ttl.to_double()
  let key = request.key()
  let record : Json = {
    "version": 1,
    "key": Json::string(key),
    "createdAt": Json::number(created),
    "expiresAt": Json::number(expires),
    "probability": Json::number(probability),
  }
  guard @env.rand(16) is Some(entropy) else {
    raise PredicateError::CacheWriteFailed
  }
  let nonce = @crypto.bytes_to_hex_string(entropy)
  let path = cache_path(request, cache_dir)
  let directory = path.dirname()
  let temporary = directory / ".\{key}.\{nonce}.tmp"
  try {
    @fs.mkdir(
      directory.to_string(),
      permission=0o700,
      recursive=true,
      allow_exist=true,
    )
    @async.protect_from_cancel(async fn() {
      let temporary = temporary.to_string()
      let file = @fs.create(temporary, allow_existing=false, permission=0o600)
      errdefer (@fs.remove(temporary, allow_missing=true) catch { _ => () })
      {
        defer file.close()
        file.write(record.stringify())
        file.sync()
      }
      @fs.rename(temporary, path.to_string(), replace=true)
    })
  } catch {
    _ => raise PredicateError::CacheWriteFailed
  }
}
