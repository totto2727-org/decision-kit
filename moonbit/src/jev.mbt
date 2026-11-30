///|
fn jev_input(request : PredicateRequest) -> Map[String, Json] {
  let questions : Map[String, Json] = Map([])
  questions[request.predicate.name] = {
    "type": "noul",
    "instructions": Json::string(request.predicate.instructions),
  }
  { "state": Json::string(request.input), "questions": Json::object(questions) }
}

///|
fn jev_workers_body(request : PredicateRequest) -> Json {
  {
    "model": Json::string(request.connection.model),
    "input": Json::object(jev_input(request)),
  }
}

///|
fn jev_systemone_body(request : PredicateRequest) -> Json {
  let fields = jev_input(request)
  fields["model"] = Json::string(request.connection.model)
  Json::object(fields)
}

///|
fn jev_workers_probability(
  request : PredicateRequest,
  json : Json,
) -> Double raise PredicateError {
  guard json is Object(envelope) &&
    envelope.get("success") is Some(True) &&
    envelope.get("result") is Some(Object(job)) &&
    job.get("state") is Some(String("Completed")) &&
    job.get("result") is Some(Object(result)) else {
    raise InvalidResponse
  }
  jev_answer(request, result)
}

///|
fn jev_systemone_probability(
  request : PredicateRequest,
  json : Json,
) -> Double raise PredicateError {
  guard json is Object(result) &&
    (result.get("error") is None || result.get("error") is Some(Null)) else {
    raise InvalidResponse
  }
  jev_answer(request, result)
}

///|
fn jev_answer(
  request : PredicateRequest,
  result : Map[String, Json],
) -> Double raise PredicateError {
  guard result.get("answers") is Some(Object(answers)) &&
    answers.length() == 1 &&
    answers.get(request.predicate.name) is Some(Object(answer)) &&
    answer.get("type") is Some(String("noul")) &&
    answer.get("noul") is Some(Number(probability, ..)) &&
    valid_probability(probability) else {
    raise InvalidResponse
  }
  probability
}
