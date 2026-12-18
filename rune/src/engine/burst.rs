//! Exact typed options shared by the read-only launch check and the eventual owner write.

use serde_json::{Value, json};

#[derive(Clone, Debug, Default, PartialEq, Eq, Hash)]
pub enum BurstPlacement {
    #[default]
    Automatic,
    Repo(String),
    Dir(String),
    After(String),
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct BurstSpec {
    pub profile: String,
    pub placement: BurstPlacement,
    pub name: Option<String>,
    pub skills: Vec<String>,
}

impl BurstSpec {
    pub fn automatic(profile: &str) -> Self {
        Self {
            profile: profile.into(),
            placement: BurstPlacement::Automatic,
            name: None,
            skills: vec![],
        }
    }

    pub fn params(&self, effort: &str) -> Value {
        let mut params = json!({"effort": effort, "profile": self.profile});
        match &self.placement {
            BurstPlacement::Automatic => {}
            BurstPlacement::Repo(repo) => params["repo"] = json!(repo),
            BurstPlacement::Dir(dir) => params["dir"] = json!(dir),
            BurstPlacement::After(after) => params["after"] = json!(after),
        }
        if let Some(name) = &self.name {
            params["name"] = json!(name);
        }
        if !self.skills.is_empty() {
            params["skills"] = json!(self.skills);
        }
        params
    }

    /// The same selection the owner checked, with task and the exact checked run-only omissions.
    pub fn launch(&self, effort: &str, task: &str, without: &[String]) -> Value {
        let mut params = self.params(effort);
        params["task"] = json!(task);
        if !without.is_empty() {
            params["without"] = json!(without);
        }
        params
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Skill {
    pub name: String,
    pub path: String,
    pub source: String,
    pub available: bool,
    pub reason: String,
    pub scope: Option<String>,
    pub delivery: Option<String>,
    pub seen: Option<String>,
    pub others: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SkillOffer {
    pub name: String,
    pub path: String,
    pub source: String,
    pub scope: Option<String>,
    pub delivery: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BurstCheck {
    pub checkout: Option<String>,
    pub role: Option<String>,
    pub policy: Option<String>,
    pub branch: Option<String>,
    pub base_commit: Option<String>,
    pub others: Vec<String>,
    pub problems: Vec<String>,
    pub skills: Vec<Skill>,
    pub offers: Vec<SkillOffer>,
    pub no_remote: bool,
}

impl BurstCheck {
    /// Only the names the owner included in its checked selection can be left out.
    pub fn without(&self, omitted: &[String]) -> Vec<String> {
        self.skills
            .iter()
            .filter(|s| omitted.contains(&s.name))
            .map(|s| s.name.clone())
            .collect()
    }

    pub fn ready(&self, omitted: &[String]) -> bool {
        self.problems.is_empty()
            && self
                .skills
                .iter()
                .all(|s| s.available || omitted.contains(&s.name))
    }
}

fn string(v: &Value) -> Option<String> {
    v.as_str().map(str::to_owned)
}

pub(super) fn parse(result: &Value) -> Option<BurstCheck> {
    let mut problems = Vec::new();
    let skills: Vec<_> = result["skills"]
        .as_array()?
        .iter()
        .map(|s| {
            Some(Skill {
                name: string(&s["name"])?,
                path: string(&s["path"])?,
                source: string(&s["source"])?,
                available: s["available"].as_bool()?,
                reason: string(&s["reason"])?,
                scope: string(&s["scope"]),
                delivery: string(&s["delivery"]),
                seen: string(&s["seen"]),
                others: s["others"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(string)
                    .collect(),
            })
        })
        .collect::<Option<_>>()?;
    for item in result["unavailable"].as_array()? {
        let name = string(item)?;
        if !skills.iter().any(|s| s.name == name && !s.available) {
            problems.push(format!(
                "The owner reported an unavailable skill outside the checked selection: {name}."
            ));
        }
    }
    let offers = result["discoverable"]
        .as_array()?
        .iter()
        .map(|s| {
            Some(SkillOffer {
                name: string(&s["name"])?,
                path: string(&s["path"])?,
                source: string(&s["source"])?,
                scope: string(&s["scope"]),
                delivery: string(&s["delivery"]),
            })
        })
        .collect::<Option<_>>()?;
    let layout = result["layout"].as_object()?;
    if !layout.get("refused")?.is_null() && !layout["refused"].is_string() {
        return None;
    }
    for field in ["refused", "error"] {
        if let Some(reason) = layout.get(field).and_then(string) {
            problems.push(reason);
        }
    }
    let checkout = layout.get("checkout").and_then(string);
    let role = layout.get("role").and_then(string);
    let policy = layout.get("policy").and_then(string);
    if checkout.as_deref().is_none_or(str::is_empty)
        || !matches!(role.as_deref(), Some("writer" | "helper"))
        || !matches!(policy.as_deref(), Some("automatic" | "ask" | "manual"))
    {
        problems.push("The owner did not return a complete checkout plan.".into());
    }
    Some(BurstCheck {
        checkout,
        role,
        policy,
        branch: layout.get("branch").and_then(string),
        base_commit: layout.get("base_commit").and_then(string),
        others: layout
            .get("others")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(string)
            .collect(),
        problems,
        skills,
        offers,
        no_remote: result["pr_without_remote"] == true,
    })
}
